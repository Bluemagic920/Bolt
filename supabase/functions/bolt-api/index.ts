// Bolt API: one server endpoint for the website version of Bolt.
// Checks the signed-in user, their plan and usage, then does the work
// (Claude writing, website reading, image generation, Buffer posting).
import postgres from "npm:postgres@3.4.5";
import { createClient } from "npm:@supabase/supabase-js@2";
import { createGrowth, runGrowthCron } from "./growth.mjs";
import { createPostTitan } from "./posttitan.mjs";
import { createMarketing } from "./marketing-autopilot.mjs";
import { createMarketingStore } from "./marketing-store.mjs";

const db = postgres(Deno.env.get("SUPABASE_DB_URL")!, { max: 3, prepare: false });
const auth = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!);
const growth = createGrowth(db, (name: string) => Deno.env.get(name));
const posttitanOptions = {
  base: Deno.env.get("POSTTITAN_URL") || undefined,
  videoBase: Deno.env.get("SUPABASE_URL") + "/storage/v1/object/public/bolt-media",
  store: {
    get: async (uid: string) => (await db`select posttitan_key from public.bolt_secrets where user_id = ${uid}`)[0]?.posttitan_key || null,
    set: async (uid: string, key: string | null) => { await db`insert into public.bolt_secrets(user_id, posttitan_key, updated_at) values (${uid}, ${key}, now())
      on conflict (user_id) do update set posttitan_key = excluded.posttitan_key, updated_at = now()`; },
  },
};
const posttitan = createPostTitan(posttitanOptions);
const marketingPublisher = createPostTitan({...posttitanOptions, wait:8000});
const marketing = createMarketing({
  store: createMarketingStore(db),
  publisher: marketingPublisher,
  enabled: () => Deno.env.get("BOLT_MARKETING_AUTOPILOT_ENABLED") === "true",
  fetchAsset: async (uid: string, path: string) => {
    // Core validates the exact uid/UUID file path before entering this handler.
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!serviceKey || !path.startsWith(uid+"/")) throw { code:"bad_asset" };
    const storage = createClient(Deno.env.get("SUPABASE_URL")!, serviceKey, {auth:{persistSession:false,autoRefreshToken:false}});
    const {data,error} = await storage.storage.from("bolt-marketing-assets").download(path);
    if(error || !data || data.size>25*1024*1024) throw {code:"bad_asset"};
    return new Uint8Array(await data.arrayBuffer());
  },
});
const hasPostTitan = async (uid: string) => { try { return !!(await db`select posttitan_key from public.bolt_secrets where user_id = ${uid}`)[0]?.posttitan_key; } catch { return false; } };

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) =>
  new Response(JSON.stringify(b), { status, headers: { ...CORS, "Content-Type": "application/json" } });

// Monthly allowances per plan (owner and done-for-you are unlimited).
const LIMITS: Record<string, { ai: number; images: number }> = {
  starter: { ai: 300, images: 40 },
  agency: { ai: 1000, images: 120 },
  dfy: { ai: 100000, images: 100000 },
};

// Website-reading and image helpers that already live in the database.
const READER: Record<string, string> = {
  fetch_page_to: "$1::text, $2::text",
  fetch_image_to: "$1::text, $2::text",
  chunk: "$1::text, $2::int, $3::int",
  save_media: "$1::text, $2::text",
  gen_image_to: "$1::text, ($2::text)::jsonb",
};

function monthKey() {
  const d = new Date();
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

async function account(uid: string) {
  const rows = await db`select * from public.bolt_accounts where user_id = ${uid}`;
  let a = rows[0];
  if (!a) {
    const ins = await db`insert into public.bolt_accounts(user_id) values (${uid}) on conflict do nothing returning *`;
    a = ins[0] || (await db`select * from public.bolt_accounts where user_id = ${uid}`)[0];
  }
  if (a.usage_month !== monthKey()) {
    await db`update public.bolt_accounts set usage_month = ${monthKey()}, ai_posts = 0, ai_images = 0 where user_id = ${uid}`;
    a.usage_month = monthKey(); a.ai_posts = 0; a.ai_images = 0;
  }
  return a;
}

function active(a: any) {
  if (a.is_owner) return true;
  if (a.status === "active") return true;
  if (a.status === "trialing" && (!a.trial_ends || new Date(a.trial_ends) > new Date())) return true;
  return false;
}

async function useQuota(a: any, kind: "ai" | "images") {
  if (a.is_owner) return null;
  const lim = LIMITS[a.plan] || { ai: 0, images: 0 };
  const used = kind === "ai" ? a.ai_posts : a.ai_images;
  const max = kind === "ai" ? lim.ai : lim.images;
  if (used >= max) return kind === "ai"
    ? `You've used this month's ${max} AI requests. More unlock on the 1st, or upgrade your plan.`
    : `You've used this month's ${max} AI images. More unlock on the 1st, or upgrade your plan.`;
  if (kind === "ai") await db`update public.bolt_accounts set ai_posts = ai_posts + 1 where user_id = ${a.user_id}`;
  else await db`update public.bolt_accounts set ai_images = ai_images + 1 where user_id = ${a.user_id}`;
  return null;
}

function firstJSON(t: string) {
  t = t.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  const s = t.search(/[\[{]/);
  if (s < 0) throw new Error("no json");
  let d = 0, q = false, e = false;
  for (let i = s; i < t.length; i++) {
    const c = t[i];
    if (q) { if (e) e = false; else if (c === "\\") e = true; else if (c === '"') q = false; continue; }
    if (c === '"') q = true;
    else if (c === "{" || c === "[") d++;
    else if (c === "}" || c === "]") { d--; if (!d) return JSON.parse(t.slice(s, i + 1)); }
  }
  throw new Error("unterminated json");
}

async function claude(prompt: string, system?: string) {
  const key = Deno.env.get("ANTHROPIC_API_KEY");
  if (!key) throw { code: "server", message: "AI key missing on the server." };
  const sys = [system, "Reply with one valid JSON value only. No explanation, no markdown, no code fences."].filter(Boolean).join("\n\n");
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model: "claude-sonnet-5-5", max_tokens: 12000, system: sys, messages: [{ role: "user", content: prompt }] }),
    });
    const j = await r.json();
    if (r.status === 429 || r.status === 529) throw { code: "rate_limited", message: "The AI is busy. Try again in a minute." };
    if (!r.ok) throw { code: "server", message: j?.error?.message || "AI error" };
    const text = (j.content || []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("");
    try { return firstJSON(text); } catch { if (attempt) throw { code: "invalid_json", message: "The answer came back garbled. Try again." }; }
  }
}

// ---------- Buffer (customer's own API key, GraphQL API) ----------
async function bufferKey(uid: string) {
  const r = await db`select buffer_key from public.bolt_secrets where user_id = ${uid}`;
  return r[0]?.buffer_key || null;
}
async function bufferGQL(key: string, query: string, variables: Record<string, unknown> = {}) {
  const send = (auth: string) => fetch("https://api.buffer.com", {
    method: "POST",
    headers: { Authorization: auth, "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  let r = await send(`Bearer ${key}`);
  let j: any = await r.json().catch(() => ({}));
  const unauth = (r: Response, j: any) => r.status === 401 || r.status === 403 || j?.errors?.some((e: any) => e?.extensions?.code === "UNAUTHENTICATED");
  if (unauth(r, j)) { r = await send(key); j = await r.json().catch(() => ({})); }
  if (unauth(r, j)) throw { code: "buffer_key", message: "Buffer didn't accept that API key. Copy it again from Buffer → Settings → API." };
  if (j.errors?.length) throw { code: "buffer", message: j.errors.map((e: any) => e.message).join("; ") };
  return j.data;
}


// ---------- email (Resend) ----------
const MAIL_FROM = "Bolt <alerts@mail.profitharborai.com>";
const MAIL_SUPPORT = "support@profitharborai.com";
const hx = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
async function sendMail(to: string, subject: string, html: string, text: string, replyTo: string, from = MAIL_FROM) {
  const key = Deno.env.get("RESEND_API_KEY");
  if (!key) throw { code: "mail", message: "Email isn't set up yet." };
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from, to: [to], reply_to: replyTo, subject, html, text }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw { code: "mail", message: j?.message || `Email failed (${r.status}).` };
  return j.id;
}
async function mailQuota(uid: string, kind: string, max: number) {
  const r = await db`select count(*)::int n from public.bolt_alerts_sent where user_id = ${uid} and kind = ${kind} and sent_at > now() - interval '1 day'`;
  return (r[0]?.n || 0) < max;
}
const MEDIA_URL = "https://atjmhdhabonolouuiblm.supabase.co/functions/v1/media/";
// Logos live in bolt_agency and are copied into public.media (which drops rows after 120 days); this keeps the copy fresh.
async function keepLogo(g: any) {
  const m = /\/media\/([a-z0-9]{16,40})\.jpg$/.exec(g?.logo_url || "");
  if (!m || !g.logo_b64) return;
  await db`insert into public.media(id, b64, mime) values (${m[1]}, ${g.logo_b64}, ${g.logo_mime || "image/png"}) on conflict (id) do update set created_at = now()`;
}
async function agencyFor(uid: string) {
  const r = await db`select g.* from public.bolt_agency g join public.bolt_accounts a on a.user_id = g.user_id
    where g.user_id = ${uid} and (a.is_owner or a.plan in ('agency', 'dfy')) and g.name <> ''`;
  if (r[0]) { try { await keepLogo(r[0]); } catch (e) { console.error(e); } }
  return r[0] || null;
}
function reportHtml(rep: any, note: string, from: string, ag: any = null) {
  const c = ag && /^#[0-9a-f]{6}$/i.test(ag.color || "") ? ag.color : /^#[0-9a-f]{6}$/i.test(rep.color || "") ? rep.color : "#2F5BFF";
  const tot = Object.entries(rep.totals || {}).slice(0, 8);
  if (rep.blogs) tot.push(["Blog articles", rep.blogs]);
  const cells = tot.map(([k, v]) => `<td style="padding:6px;width:25%"><div style="background:#EAF2FF;border-radius:14px;padding:12px"><div style="font-size:24px;font-weight:700;color:${c}">${hx(Number(v).toLocaleString("en-US"))}</div><div style="font-size:13px;font-weight:700;color:#1B2A6B">${hx(k)}</div></div></td>`);
  const rows: string[] = []; for (let i = 0; i < cells.length; i += 4) rows.push(`<tr>${cells.slice(i, i + 4).join("")}</tr>`);
  const top = (rep.top || []).slice(0, 3).map((p: any) => `<tr><td style="padding:8px 0;border-top:1px solid #D3E1FB">${/^https:/.test(p.image || "") ? `<img src="${hx(p.image)}" width="64" height="64" style="float:left;margin-right:12px;border-radius:10px;object-fit:cover" alt="">` : ""}<b>${hx(p.platform)} · ${hx(p.date)}</b><br><span style="font-size:14px">${hx(String(p.text || "").slice(0, 160))}</span><br><span style="font-size:13px;color:#5468A8">${hx(p.stats || "")}</span></td></tr>`).join("");
  const tips = (rep.tips || []).slice(0, 5).map((t: string) => `<li style="margin:4px 0">${hx(t)}</li>`).join("");
  return `<!doctype html><html><body style="margin:0;background:#EAF2FF;font-family:Arial,Helvetica,sans-serif;color:#1B2A6B"><table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#fff;border-radius:20px;overflow:hidden">
${ag ? `<tr><td style="padding:16px 24px;border-bottom:1px solid #D3E1FB">${/^https:/.test(ag.logo_url || "") ? `<img src="${hx(ag.logo_url)}" alt="${hx(ag.name)}" height="40" style="height:40px;max-width:180px;vertical-align:middle">` : `<b style="font-size:18px">${hx(ag.name)}</b>`}</td></tr>` : ""}
<tr><td style="background:${c};color:#fff;padding:22px 24px"><div style="font-size:22px;font-weight:700">${hx(rep.brand)} marketing report</div><div style="font-size:15px;opacity:.9">${hx(rep.period)}</div></td></tr>
${note ? `<tr><td style="padding:18px 24px 0;font-size:15px;line-height:1.5;white-space:pre-wrap">${hx(note)}</td></tr>` : ""}
<tr><td style="padding:14px 18px"><table width="100%" cellpadding="0" cellspacing="0">${rows.join("") || '<tr><td style="padding:6px">No posts went out in this period.</td></tr>'}</table></td></tr>
${top ? `<tr><td style="padding:4px 24px 8px"><div style="font-size:17px;font-weight:700;margin-bottom:4px">Best posts</div><table width="100%" cellpadding="0" cellspacing="0">${top}</table></td></tr>` : ""}
${tips ? `<tr><td style="padding:8px 24px"><div style="font-size:17px;font-weight:700">What's working</div><ul style="padding-left:20px;margin:6px 0;font-size:15px">${tips}</ul></td></tr>` : ""}
<tr><td style="padding:8px 24px 24px;font-size:15px"><b>Coming up:</b> ${hx(rep.next || 0)} posts approved and ready to go out.</td></tr>
</table><p style="font-size:12px;color:#5468A8;max-width:560px;margin:14px auto 0">${ag ? `Prepared by ${hx(ag.name)}${ag.website ? " · " + hx(ag.website) : ""}. Reply to this email to reach us.` : `Sent by ${hx(from)} using Bolt. Reply to this email to reach them.`} Numbers come from the social networks and can lag by a day.</p></td></tr></table></body></html>`;
}


// ---------- email series (a brand emails its own customers) ----------
const SEND_LIMIT: Record<string, number> = { starter: 500, agency: 2000, dfy: 5000, owner: 5000 };
const UNSUB_PAGE = "https://bolt.profitharborai.com/unsubscribe/?c=";
const UNSUB_POST = "https://atjmhdhabonolouuiblm.supabase.co/functions/v1/bolt-review?unsub=";
const EMAIL_RE = /^[^@\s<>,;"']+@[^@\s<>,;"']+\.[a-z]{2,}$/i;
const cleanName = (x: unknown) => String(x ?? "").replace(/[<>"\r\n,;]/g, "").trim().slice(0, 60);
function seriesHtml(sr: any, m: any, contact: any) {
  const c = /^#[0-9a-f]{6}$/i.test(sr.color || "") ? sr.color : "#2F5BFF";
  const first = String(contact.name || "").split(/\s+/)[0];
  const body = String(m.body || "").replace(/\{first ?name\}|\[first ?name\]/gi, first || "there");
  const paras = body.split(/\n{2,}/).map((p) => `<p style="margin:0 0 14px;font-size:16px;line-height:1.6">${hx(p).replace(/\n/g, "<br>").replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" style="color:' + c + '">$1</a>')}</p>`).join("");
  const unsub = UNSUB_PAGE + contact.id;
  return {
    html: `<!doctype html><html><body style="margin:0;background:#f4f6fb;font-family:Arial,Helvetica,sans-serif;color:#1f2a44"><span style="display:none;max-height:0;overflow:hidden">${hx(m.preview || "")}</span><table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table width="100%" cellpadding="0" cellspacing="0" style="max-width:580px;background:#fff;border-radius:16px;overflow:hidden;border-top:6px solid ${c}"><tr><td style="padding:26px 26px 12px">${paras}</td></tr></table>
<p style="font-size:12px;line-height:1.5;color:#6b7591;max-width:560px;margin:14px auto 0">${hx(sr.from_name)} · ${hx(sr.address)}<br>You're getting this because you signed up with ${hx(sr.from_name)}. <a href="${unsub}" style="color:#6b7591">Unsubscribe</a></p></td></tr></table></body></html>`,
    text: `${body}\n\n--\n${sr.from_name} · ${sr.address}\nUnsubscribe: ${unsub}`,
  };
}
async function sendSeriesMail(sr: any, m: any, contact: any) {
  const key = Deno.env.get("RESEND_API_KEY");
  if (!key) throw { code: "mail", message: "Email isn't set up yet." };
  const { html, text } = seriesHtml(sr, m, contact);
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: `${cleanName(sr.from_name) || "Bolt"} <hello@mail.profitharborai.com>`, to: [contact.email], reply_to: sr.reply_to,
      subject: String(m.subject || "").slice(0, 150), html, text,
      headers: { "List-Unsubscribe": `<${UNSUB_POST}${contact.id}>, <mailto:${MAIL_SUPPORT}?subject=unsubscribe%20${contact.id}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" },
    }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw { code: "mail", message: j?.message || `Email failed (${r.status}).` };
  return j.id as string;
}
async function processSeries() {
  const out = { sent: 0, failed: 0, done: 0 };
  const due = await db`
    select s.id as series_id, s.user_id, m.contact_id, st.step, s.emails->st.step as msg
    from public.bolt_series s
    join public.bolt_accounts a on a.user_id = s.user_id
    join public.bolt_series_members m on m.series_id = s.id
    join public.bolt_contacts c on c.id = m.contact_id and c.unsubscribed_at is null
    cross join lateral generate_series(0, jsonb_array_length(s.emails) - 1) as st(step)
    where s.status = 'active'
      and (a.is_owner or a.status = 'active' or (a.status = 'trialing' and (a.trial_ends is null or a.trial_ends > now())))
      and m.joined_at + make_interval(days => coalesce((s.emails->st.step->>'sendDay')::int, st.step * 3)) <= now()
      and not exists (select 1 from public.bolt_series_sends x where x.series_id = s.id and x.contact_id = m.contact_id and x.step = st.step)
    order by s.created_at, m.joined_at, st.step
    limit 600`;
  const sentToday = new Map<string, number>(), limitOf = new Map<string, number>();
  const series = new Map<string, any>(), contacts = new Map<string, any>();
  for (const d of due) {
    if (!limitOf.has(d.user_id)) {
      const a = (await db`select plan, is_owner from public.bolt_accounts where user_id = ${d.user_id}`)[0] || {};
      limitOf.set(d.user_id, SEND_LIMIT[a.is_owner ? "owner" : a.plan] || 300);
      sentToday.set(d.user_id, (await db`select count(*)::int n from public.bolt_series_sends where user_id = ${d.user_id} and sent_at > now() - interval '1 day'`)[0].n);
    }
    if (sentToday.get(d.user_id)! >= limitOf.get(d.user_id)!) continue;
    // only one step per contact per run, so a late joiner doesn't get the whole series at once
    const ck = d.series_id + d.contact_id;
    if (contacts.has("run:" + ck)) continue; contacts.set("run:" + ck, 1);
    if (!series.has(d.series_id)) series.set(d.series_id, (await db`select * from public.bolt_series where id = ${d.series_id}`)[0]);
    if (!contacts.has(d.contact_id)) contacts.set(d.contact_id, (await db`select * from public.bolt_contacts where id = ${d.contact_id}`)[0]);
    const got = await db`insert into public.bolt_series_sends(series_id, contact_id, step, user_id) values (${d.series_id}, ${d.contact_id}, ${d.step}, ${d.user_id}) on conflict do nothing returning 1`;
    if (!got.length) continue;
    try {
      const id = await sendSeriesMail(series.get(d.series_id), d.msg, contacts.get(d.contact_id));
      await db`update public.bolt_series_sends set resend_id = ${id} where series_id = ${d.series_id} and contact_id = ${d.contact_id} and step = ${d.step}`;
      out.sent++; sentToday.set(d.user_id, sentToday.get(d.user_id)! + 1);
    } catch (e: any) {
      out.failed++;
      await db`update public.bolt_series_sends set error = ${String(e?.message || e).slice(0, 300)} where series_id = ${d.series_id} and contact_id = ${d.contact_id} and step = ${d.step}`;
    }
  }
  return out;
}
async function seriesStats(uid: string, brandId: string) {
  return await db`
    select s.id, s.name, s.status, s.created_at, s.auto_join, jsonb_array_length(s.emails) as steps, s.emails,
      (select count(*)::int from public.bolt_series_members m where m.series_id = s.id) as members,
      (select count(*)::int from public.bolt_series_sends x where x.series_id = s.id and x.error is null) as sent,
      (select count(*)::int from public.bolt_series_sends x where x.series_id = s.id and x.error is not null) as failed
    from public.bolt_series s where s.user_id = ${uid} and s.brand_id = ${brandId} order by s.created_at desc limit 20`;
}

// ---------- WordPress (customer's own site, Application Password) ----------
function wpSiteUrl(raw: string) {
  let s = String(raw || "").trim();
  if (!s) throw { code: "bad_request", message: "Type your website address." };
  if (!/^https?:\/\//i.test(s)) s = "https://" + s;
  let u: URL;
  try { u = new URL(s); } catch { throw { code: "bad_request", message: "That website address doesn't look right." }; }
  const h = u.hostname.toLowerCase();
  if (u.protocol !== "https:") throw { code: "bad_request", message: "Your site needs to use https:// to connect safely." };
  if (!h.includes(".") || /^[\d.]+$/.test(h) || h.includes(":") || /(^|\.)localhost$|\.local$|\.internal$/.test(h))
    throw { code: "bad_request", message: "That website address doesn't look right." };
  return (u.origin + u.pathname).replace(/\/+$/, "").replace(/\/wp-admin.*$/i, "").replace(/\/wp-login\.php.*$/i, "");
}
async function wpCall(site: { site_url: string; username: string; app_password: string }, path: string, init: RequestInit = {}) {
  const authz = "Basic " + btoa(unescape(encodeURIComponent(`${site.username}:${site.app_password.replace(/\s+/g, "")}`)));
  const headers = { Authorization: authz, Accept: "application/json", ...(init.headers || {}) } as Record<string, string>;
  const [p, q] = path.split("?");
  const urls = [`${site.site_url}/wp-json/wp/v2/${p}${q ? "?" + q : ""}`, `${site.site_url}/?rest_route=/wp/v2/${p}${q ? "&" + q : ""}`];
  let last: any = null;
  for (const url of urls) {
    let r: Response;
    try { r = await fetch(url, { ...init, headers, redirect: "follow", signal: AbortSignal.timeout(25000) }); }
    catch { last = { code: "wp_down", message: "Couldn't reach your website. Check the address and try again." }; continue; }
    const text = await r.text();
    let j: any = null; try { j = JSON.parse(text); } catch { /* not JSON */ }
    if (r.ok && j !== null) return j;
    if (j && j.code) {
      if (r.status === 401 || j.code === "rest_not_logged_in" || j.code === "incorrect_password" || j.code === "invalid_username")
        throw { code: "wp_auth", message: "WordPress didn't accept that username and application password. Make a new application password and try again." };
      if (r.status === 403) throw { code: "wp_forbidden", message: "That WordPress user isn't allowed to publish posts. Use an Administrator, Editor or Author account." };
      throw { code: "wp_error", message: "WordPress said: " + (j.message || j.code) };
    }
    last = { code: "wp_no_api", message: "Bolt couldn't find WordPress at that address. Make sure it's a WordPress site and its REST API isn't blocked by a security plugin." };
  }
  throw last;
}
async function wpSite(uid: string, brandId: string) {
  const r = await db`select * from public.bolt_sites where user_id = ${uid} and brand_id = ${brandId}`;
  if (!r[0]) throw { code: "no_site", message: "Connect this brand's website first (Brands → Your website)." };
  return r[0];
}

// ---------- Owner blog on profitharborai.com (GitHub Pages repo) ----------
const BLOG_REPO = "Bluemagic920/wealthforge-ai";
const BLOG_URL = "https://profitharborai.com/blog";
const hEsc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
async function gh(method: string, path: string, body?: unknown) {
  const token = Deno.env.get("GITHUB_BLOG_TOKEN");
  if (!token) throw { code: "no_github", message: "The blog isn't connected to GitHub yet (GITHUB_BLOG_TOKEN missing)." };
  const r = await fetch(`https://api.github.com/repos/${BLOG_REPO}${path ? "/" + path : ""}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "Content-Type": "application/json", "User-Agent": "bolt-blog" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j: any = await r.json().catch(() => ({}));
  if (!r.ok) throw { code: "github", status: r.status, message: "GitHub: " + (j?.message || r.status) };
  return j;
}
// One commit with several files (text or base64) and deletions.
async function ghCommit(message: string, files: { path: string; text?: string; b64?: string }[], deletes: string[] = []) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const ref = await gh("GET", "git/ref/heads/main");
    const parent = ref.object.sha;
    const base = (await gh("GET", `git/commits/${parent}`)).tree.sha;
    const tree: any[] = [];
    for (const f of files) {
      if (f.b64 !== undefined) {
        const blob = await gh("POST", "git/blobs", { content: f.b64, encoding: "base64" });
        tree.push({ path: f.path, mode: "100644", type: "blob", sha: blob.sha });
      } else tree.push({ path: f.path, mode: "100644", type: "blob", content: f.text });
    }
    for (const p of deletes) {
      try { await gh("GET", `contents/${p}?ref=main`); tree.push({ path: p, mode: "100644", type: "blob", sha: null }); } catch { /* not there */ }
    }
    const t = await gh("POST", "git/trees", { base_tree: base, tree });
    const c = await gh("POST", "git/commits", { message, tree: t.sha, parents: [parent] });
    try { await gh("PATCH", "git/refs/heads/main", { sha: c.sha }); return c.sha; }
    catch (e: any) { if (attempt || e?.status !== 422) throw e; }
  }
}
const BLOG_CSS = `:root{--bg:#EAF2FF;--ink:#1B2A6B;--soft:#5468A8;--line:#D3E1FB;--blue:#2F5BFF;--hot:#FFD21F}*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:500 18px/1.7 Nunito,system-ui,sans-serif}a{color:var(--blue)}h1,h2,h3{font-family:Fredoka,Nunito,sans-serif;font-weight:600;line-height:1.15;letter-spacing:-.01em}.top{background:var(--blue);color:#fff;padding:12px max(4vw,16px);display:flex;gap:16px;align-items:center;flex-wrap:wrap}.top a{color:#fff;text-decoration:none;font-weight:800}.top .brand{font:600 22px Fredoka,Nunito,sans-serif;margin-right:auto;display:flex;align-items:center;gap:8px}.top .cta{background:var(--hot);color:var(--ink);padding:8px 16px;border-radius:999px;border-bottom:3px solid #E0A800}main{max-width:760px;margin:0 auto;padding:36px 18px 80px}.card{background:#fff;border:2px solid var(--line);border-radius:24px;padding:clamp(18px,4vw,36px)}.meta{color:var(--soft);font-size:15px;font-weight:700}.cover{width:100%;border-radius:18px;display:block;margin:18px 0 8px}article h1{font-size:clamp(30px,5vw,44px);margin:6px 0 8px}article h2{font-size:26px;margin:34px 0 8px}article h3{font-size:21px}article li{margin:4px 0}.box{background:var(--hot);border-radius:22px;padding:22px 24px;margin-top:34px}.box h2{margin:0 0 6px;font-size:24px}.box a{display:inline-block;margin-top:10px;background:var(--ink);color:#fff;padding:10px 20px;border-radius:999px;text-decoration:none;font-weight:800}.list{display:grid;gap:14px}.item{display:grid;grid-template-columns:160px 1fr;gap:16px;background:#fff;border:2px solid var(--line);border-radius:22px;padding:14px;text-decoration:none;color:inherit}.item:hover{border-color:var(--blue)}.item img{width:100%;aspect-ratio:1200/628;object-fit:cover;border-radius:14px}.item h2{font-size:22px;margin:2px 0 4px}.item p{margin:0;color:var(--soft);font-size:16px}footer{text-align:center;color:var(--soft);font-size:14px;padding:0 16px 40px}@media(max-width:600px){.item{grid-template-columns:1fr}}`;
function blogShell(title: string, desc: string, canonical: string, image: string, inner: string, ld?: unknown) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${hEsc(title)}</title><meta name="description" content="${hEsc(desc)}"><link rel="canonical" href="${canonical}"><meta property="og:type" content="${ld ? "article" : "website"}"><meta property="og:title" content="${hEsc(title)}"><meta property="og:description" content="${hEsc(desc)}"><meta property="og:url" content="${canonical}"><meta property="og:image" content="${image}"><meta name="twitter:card" content="summary_large_image"><link rel="icon" href="/bolt-logo.svg" type="image/svg+xml"><link rel="preconnect" href="https://fonts.googleapis.com"><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Fredoka:wght@600&family=Nunito:wght@500;700;800&display=swap"><style>${BLOG_CSS}</style>${ld ? `<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, "\\u003c")}</script>` : ""}</head><body><header class="top"><a class="brand" href="/"><img src="/bolt-logo.svg" alt="" width="30" height="30">ProfitHarbor AI</a><a href="/blog/">Blog</a><a href="https://bolt.profitharborai.com/">Bolt</a><a class="cta" href="https://bolt.profitharborai.com/app/">Start free trial</a></header><main>${inner}</main><footer>&copy; ${new Date().getUTCFullYear()} ProfitHarbor AI · <a href="/privacy-policy.html">Privacy</a> · <a href="/terms-of-service.html">Terms</a></footer></body></html>`;
}
const fmtDay = (d: string | Date) => new Date(d).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "America/Phoenix" });
function blogPostPage(p: any) {
  const url = `${BLOG_URL}/${p.slug}/`;
  const img = p.cover_b64 ? `${url}cover.jpg` : "https://profitharborai.com/profitharbor-logo.png";
  const ld = { "@context": "https://schema.org", "@type": "BlogPosting", headline: p.title, description: p.description, datePublished: new Date(p.published_at).toISOString(), image: img, mainEntityOfPage: url, author: { "@type": "Organization", name: "ProfitHarbor AI" }, publisher: { "@type": "Organization", name: "ProfitHarbor AI", logo: { "@type": "ImageObject", url: "https://profitharborai.com/profitharbor-logo.png" } } };
  return blogShell(`${p.title} | ProfitHarbor AI`, p.description, url, img,
    `<article class="card"><a class="meta" href="/blog/">&larr; All articles</a><h1>${hEsc(p.title)}</h1><div class="meta">${fmtDay(p.published_at)}</div>${p.cover_b64 ? `<img class="cover" src="cover.jpg" alt="${hEsc(p.title)}" width="1200" height="628">` : ""}${p.html}<div class="box"><h2>Let Bolt do your marketing</h2>Paste your website and Bolt writes on-brand posts, ads, emails and blog articles, then posts them for you. Try it free for 7 days.<br><a href="https://bolt.profitharborai.com/">See how Bolt works</a></div></article>`, ld);
}
function blogIndexPage(all: any[]) {
  const items = all.map((p) => `<a class="item" href="/blog/${p.slug}/">${p.has_cover ? `<img src="/blog/${p.slug}/cover.jpg" alt="" loading="lazy">` : `<img src="/profitharbor-logo.png" alt="" loading="lazy" style="object-fit:contain;background:#fff">`}<div><div class="meta">${fmtDay(p.published_at)}</div><h2>${hEsc(p.title)}</h2><p>${hEsc(p.description)}</p></div></a>`).join("");
  return blogShell("Marketing tips for small businesses | ProfitHarbor AI blog", "Practical, plain-English marketing tips for small businesses: social media, Google, SEO and AI tools that save time.", `${BLOG_URL}/`, "https://profitharborai.com/profitharbor-logo.png",
    `<h1 style="font-size:clamp(32px,5vw,48px);margin:0 0 6px">Marketing tips for small businesses</h1><p class="meta" style="margin:0 0 22px">Plain-English ideas to get more customers from social media, Google and AI search.</p><div class="list">${items || "<p>New articles are on the way.</p>"}</div>`);
}
function blogSitemap(all: any[]) {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url><loc>${BLOG_URL}/</loc><lastmod>${new Date().toISOString().slice(0, 10)}</lastmod></url>\n${all.map((p) => `  <url><loc>${BLOG_URL}/${p.slug}/</loc><lastmod>${new Date(p.published_at).toISOString().slice(0, 10)}</lastmod></url>`).join("\n")}\n</urlset>\n`;
}
// Publish these slugs (already marked published in the DB) and/or remove others, rebuilding the list and sitemap.
async function blogSync(publish: any[], remove: string[] = []) {
  const all = await db`select slug, title, description, published_at, cover_b64 is not null as has_cover from public.bolt_blog_posts where status = 'published' order by published_at desc`;
  const files: { path: string; text?: string; b64?: string }[] = [];
  for (const p of publish) {
    files.push({ path: `blog/${p.slug}/index.html`, text: blogPostPage(p) });
    if (p.cover_b64) files.push({ path: `blog/${p.slug}/cover.jpg`, b64: p.cover_b64 });
  }
  files.push({ path: "blog/index.html", text: blogIndexPage(all) }, { path: "blog/sitemap.xml", text: blogSitemap(all) });
  const del = remove.flatMap((s) => [`blog/${s}/index.html`, `blog/${s}/cover.jpg`]);
  const msg = publish.length ? `Blog: publish ${publish.map((p) => p.slug).join(", ")}` : remove.length ? `Blog: remove ${remove.join(", ")}` : "Blog: rebuild list";
  await ghCommit(msg, files, del);
}
async function blogPublishDue() {
  const due = await db`update public.bolt_blog_posts set status = 'published', published_at = coalesce(publish_at, now())
                       where status = 'scheduled' and publish_at <= now() returning *`;
  if (due.length) {
    try { await blogSync(due); }
    catch (e) { await db`update public.bolt_blog_posts set status = 'scheduled' where slug in ${db(due.map((d: any) => d.slug))}`; throw e; }
  }
  return due.map((d: any) => d.slug);
}

// ---------- Stripe ----------
const PRICES: Record<string, { price: string; trial: number }> = {
  starter: { price: "price_1UiL21AQCOww3CbZzMCIp59j", trial: 7 },
  agency: { price: "price_1UiL2DAQCOww3CbZZggBKW1A", trial: 7 },
  dfy: { price: "price_1UiL2EAQCOww3CbZTGiVFXxb", trial: 0 },
};
const PLAN_OF: Record<string, string> = Object.fromEntries(Object.entries(PRICES).map(([k, v]) => [v.price, k]));
const APP_URL = "https://bolt.profitharborai.com/app/";
function form(obj: Record<string, unknown>, prefix = "", out: string[] = []) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === "object") form(v as Record<string, unknown>, key, out);
    else out.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(v))}`);
  }
  return out.join("&");
}
async function stripe(method: string, path: string, body?: Record<string, unknown>) {
  const key = Deno.env.get("STRIPE_SECRET_KEY");
  if (!key) throw { code: "server", message: "Payments aren't set up yet." };
  const r = await fetch(`https://api.stripe.com/v1/${path}`, {
    method,
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: body ? form(body) : undefined,
  });
  const j = await r.json();
  if (!r.ok) throw { code: "stripe", message: j?.error?.message || "Payment error" };
  return j;
}
async function saveSub(uid: string, sub: any) {
  const price = sub?.items?.data?.[0]?.price?.id;
  const plan = PLAN_OF[price] || "none";
  const status = ["trialing", "active", "past_due"].includes(sub.status) ? (sub.status === "past_due" ? "active" : sub.status) : sub.status;
  const trialEnds = sub.trial_end ? new Date(sub.trial_end * 1000).toISOString() : null;
  await db`update public.bolt_accounts set plan = ${plan}, status = ${status}, trial_ends = ${trialEnds},
           stripe_customer = ${typeof sub.customer === "string" ? sub.customer : sub.customer?.id}, stripe_subscription = ${sub.id}
           where user_id = ${uid}`;
}

// ---------- voiceover (Gemini text-to-speech) ----------
async function speak(text: string, voice: string, style: string) {
  const key = Deno.env.get("GEMINI_API_KEY");
  if (!key) throw { code: "server", message: "Voiceover isn't set up yet." };
  // Send only the words to be spoken: some TTS models read any instructions aloud. The chosen voice sets the tone.
  void style;
  const prompt = text;
  let last = "";
  for (const model of ["gemini-3.8-flash-tts", "gemini-2.5-flash-preview-tts"]) {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: "POST", headers: { "x-goog-api-key": key, "Content-Type": "application/json" },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { responseModalities: ["AUDIO"], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } } }),
    });
    const j = await r.json().catch(() => ({}));
    const part = j?.candidates?.[0]?.content?.parts?.find((x: any) => x.inlineData)?.inlineData;
    if (r.ok && part?.data) {
      const rate = Number((/rate=(\d+)/.exec(part.mimeType || "") || [])[1]) || 24000;
      return { b64: part.data, rate, mime: part.mimeType };
    }
    last = j?.error?.message || `status ${r.status}`;
  }
  throw { code: "server", message: "The voiceover couldn't be made right now (" + last + "). Try again, or make the video with music only." };
}


// ---------- AI search check (does an AI assistant recommend this business?) ----------
async function aiAsk(q: string) {
  const key = Deno.env.get("GEMINI_API_KEY");
  if (!key) throw { code: "server", message: "Search isn't set up yet." };
  const prompt = `A customer asks an AI assistant: "${q}"\nAnswer the way a helpful assistant would, using Google Search, naming specific local businesses where it makes sense. Keep it under 150 words. Then on the last line write only this JSON: {"recommended":["each business name you recommended, in order"]}`;
  const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent", {
    method: "POST", headers: { "x-goog-api-key": key, "Content-Type": "application/json" },
    body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], tools: [{ google_search: {} }] }),
  });
  const j = await r.json();
  if (!r.ok) throw { code: "server", message: j?.error?.message || "The check failed." };
  const cand = j.candidates?.[0] || {};
  const text = (cand.content?.parts || []).map((x: any) => x.text || "").join("");
  let rec: string[] = [];
  const at = text.lastIndexOf('{"recommended"');
  try { if (at >= 0) rec = firstJSON(text.slice(at)).recommended || []; } catch { rec = []; }
  const answer = (at >= 0 ? text.slice(0, at) : text).trim().slice(0, 1400);
  const sources = (cand.groundingMetadata?.groundingChunks || []).map((c: any) => c.web).filter(Boolean).slice(0, 8).map((w: any) => ({ title: String(w.title || "").slice(0, 100), uri: String(w.uri || "") }));
  return { q, answer, recommended: rec.map((x) => String(x).slice(0, 80)).slice(0, 10), sources };
}


async function findEvents(where: string, industry: string, from: string, to: string) {
  const key = Deno.env.get("GEMINI_API_KEY");
  if (!key) throw { code: "server", message: "Search isn't set up yet." };
  const prompt = `Use Google Search to find real public events happening in or near ${where} between ${from} and ${to}: festivals, markets, parades, holiday light shows, big games, concerts, charity runs, school breaks and community days. Only include events with a confirmed date in that range. Reply with only a JSON array, at most 10 items: [{"date":"YYYY-MM-DD (first day)","name":"event name","where":"venue or area","idea":"one sentence: a post idea for a ${industry || "local"} business tied to this event"}]`;
  const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent", {
    method: "POST", headers: { "x-goog-api-key": key, "Content-Type": "application/json" },
    body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], tools: [{ google_search: {} }] }),
  });
  const j = await r.json();
  if (!r.ok) throw { code: "server", message: j?.error?.message || "Event search failed." };
  const text = (j.candidates?.[0]?.content?.parts || []).map((x: any) => x.text || "").join("");
  let list: any[] = [];
  try { list = firstJSON(text); } catch { list = []; }
  if (!Array.isArray(list)) list = [];
  return list.filter((e) => /^\d{4}-\d{2}-\d{2}$/.test(String(e.date)) && e.date >= from && e.date <= to && e.name)
    .map((e) => ({ date: e.date, name: String(e.name).slice(0, 90), where: String(e.where || "").slice(0, 90), idea: String(e.idea || "").slice(0, 200) }))
    .sort((a, b) => a.date.localeCompare(b.date)).slice(0, 10);
}

// ---------- business search (Gemini + Google Search) ----------
async function findBusinesses(what: string, where: string) {
  const key = Deno.env.get("GEMINI_API_KEY");
  if (!key) throw { code: "server", message: "Search isn't set up yet." };
  const prompt = `Use Google Search to find 15 real, currently operating local ${what} businesses in ${where} that have their own website. Prefer small and mid-size independent businesses over national chains and directories. Reply with only a JSON array, no other text: [{"name":"","website":"https://...","address":"","phone":""}]. Use the business's own website domain (not Yelp, Facebook, Angi, BBB, Nextdoor or Google). If you are not sure of a website, leave that business out.`;
  const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent", {
    method: "POST", headers: { "x-goog-api-key": key, "Content-Type": "application/json" },
    body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], tools: [{ google_search: {} }] }),
  });
  const j = await r.json();
  if (!r.ok) throw { code: "server", message: j?.error?.message || "Search failed." };
  const text = (j.candidates?.[0]?.content?.parts || []).map((x: any) => x.text || "").join("");
  let list: any[] = [];
  try { list = firstJSON(text); } catch { list = []; }
  if (!Array.isArray(list)) list = [];
  const bad = /(^|\.)(yelp|facebook|angi|homeadvisor|bbb|nextdoor|google|yellowpages|thumbtack|instagram|linkedin)\./i;
  const seen = new Set<string>();
  list = list.filter((b) => {
    try { const u = new URL(String(b.website || "")); if (!/^https?:$/.test(u.protocol) || bad.test(u.hostname)) return false; const h = u.hostname.replace(/^www\./, ""); if (seen.has(h)) return false; seen.add(h); b.website = u.origin; return true; } catch { return false; }
  }).slice(0, 20);
  const ok = await Promise.all(list.map(async (b) => {
    try { const c = new AbortController(); const t = setTimeout(() => c.abort(), 6000); const res = await fetch(b.website, { method: "GET", redirect: "follow", signal: c.signal, headers: { "User-Agent": "Mozilla/5.0 (compatible; BoltBot/1.0)" } }); clearTimeout(t); try { await res.body?.cancel(); } catch { /* ignore */ } return res.status < 500; } catch { return false; }
  }));
  return list.filter((_, i) => ok[i]).map((b) => ({ name: String(b.name || "").slice(0, 80), website: b.website, address: String(b.address || "").slice(0, 120), phone: String(b.phone || "").slice(0, 30) }));
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    // Hourly timer: publish scheduled blog articles and send due email-series emails (called by pg_cron with the shared key)
    const cronKey = req.headers.get("x-alerts-key");
    if (cronKey) {
      const k = await db`select value from public.bolt_config where key = 'alerts_key'`;
      if (!k[0]?.value || k[0].value !== cronKey) return json({ error: { code: "forbidden", message: "forbidden" } }, 403);
      const cb = await req.clone().json().catch(() => ({}));
      // Isolated, authenticated marketing cron; it must never run blog,
      // email-series, backlink or other unrelated work.
      if (cb.marketingOnly === true) {
        if (req.method !== "POST") return json({error:{code:"bad_request",message:"POST required."}},405);
        if (Deno.env.get("BOLT_MARKETING_AUTOPILOT_ENABLED") !== "true") return json({state:"paused",processed:0});
        try { return json(await marketing.tick()); }
        catch { console.warn("Bolt marketing tick unavailable"); return json({state:"unavailable"},503); }
      }
      // A dedicated authenticated Growth request must never wait behind blog/email work.
      if (cb.growthOnly === true) {
        const result = await runGrowthCron(growth, Deno.env.get("BOLT_GROWTH_PAID_ENABLED") === "true");
        return json(result.body, result.status);
      }
      if (cb.rebuild) { await blogSync([]); return json({ rebuilt: true }); }
      let emails: unknown = null;
      try { emails = await processSeries(); } catch (e: any) { emails = { error: String(e?.message || e) }; }
      const published = await blogPublishDue();
      // Do not prolong or fail the existing blog/email cron response. Supabase's
      // background-task lease keeps the separately metered growth check alive.
      let growthState = cb.skipGrowth === true ? "separate" : "paused";
      if (cb.skipGrowth !== true && Deno.env.get("BOLT_GROWTH_PAID_ENABLED") === "true") {
        const runtime = (globalThis as any).EdgeRuntime;
        if (typeof runtime?.waitUntil === "function") {
          runtime.waitUntil(growth.tick().catch(() => { console.warn("Bolt growth check unavailable"); }));
          growthState = "scheduled";
        } else growthState = "unavailable";
      }
      return json({ published, emails, growth: { state: growthState } });
    }
    const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    const { data: u, error } = await auth.auth.getUser(token);
    if (error || !u?.user) return json({ error: { code: "session_expired", message: "Please sign in again." } }, 401);
    const uid = u.user.id;
    const body = await req.json().catch(() => ({}));
    let a = await account(uid);

    // keep plan status fresh from Stripe (cheap, once per page load)
    if (body.action === "me" && !a.is_owner && a.stripe_subscription) {
      try { await saveSub(uid, await stripe("GET", `subscriptions/${a.stripe_subscription}`)); a = await account(uid); } catch (e) { console.error(e); }
    }

    if (body.action === "checkout") {
      const plan = String(body.plan || "");
      const p = PRICES[plan];
      if (!p) return json({ error: { code: "bad_request", message: "Pick a plan." } }, 400);
      const session = await stripe("POST", "checkout/sessions", {
        mode: "subscription",
        client_reference_id: uid,
        ...(a.stripe_customer ? { customer: a.stripe_customer } : { customer_email: u.user.email }),
        line_items: { 0: { price: p.price, quantity: 1 } },
        subscription_data: { ...(p.trial && !a.stripe_subscription ? { trial_period_days: p.trial } : {}), metadata: { bolt_user: uid, plan } },
        metadata: { bolt_user: uid, plan },
        automatic_tax: { enabled: true },
        billing_address_collection: "required",
        ...(a.stripe_customer ? { customer_update: { address: "auto" } } : {}),
        allow_promotion_codes: true,
        success_url: APP_URL + "?checkout={CHECKOUT_SESSION_ID}",
        cancel_url: APP_URL + "?checkout=cancel",
      });
      return json({ url: session.url });
    }
    if (body.action === "confirm") {
      const session = await stripe("GET", `checkout/sessions/${encodeURIComponent(String(body.session || ""))}?expand[]=subscription`);
      if (session.client_reference_id !== uid) return json({ error: { code: "bad_request", message: "That checkout belongs to another account." } }, 403);
      if (session.subscription) await saveSub(uid, session.subscription);
      a = await account(uid);
      return json({ ok: true, active: active(a), plan: a.plan });
    }
    if (body.action === "portal") {
      if (!a.stripe_customer) return json({ error: { code: "no_plan", message: "You don't have a paid plan yet." } }, 400);
      const ps = await stripe("POST", "billing_portal/sessions", { customer: a.stripe_customer, return_url: APP_URL });
      return json({ url: ps.url });
    }

    if (body.action === "me") {
      const hasBuffer = !!(await bufferKey(uid));
      return json({ email: u.user.email, owner: a.is_owner, billing: !!a.stripe_customer, plan: a.is_owner ? "owner" : a.plan, status: a.status, trial_ends: a.trial_ends, active: active(a), usage: { ai: a.ai_posts, images: a.ai_images, limits: a.is_owner ? null : LIMITS[a.plan] || null }, buffer: hasBuffer, posttitan: a.is_owner && await hasPostTitan(uid), alerts: a.alerts !== false });
    }
    if (body.action === "set_alerts") {
      await db`update public.bolt_accounts set alerts = ${!!body.on} where user_id = ${uid}`;
      return json({ ok: true, alerts: !!body.on });
    }
    if (body.action === "set_buffer_key") {
      const key = String(body.key || "").trim();
      if (key) await bufferGQL(key, "query { account { id } }");
      await db`insert into public.bolt_secrets(user_id, buffer_key, updated_at) values (${uid}, ${key || null}, now())
               on conflict (user_id) do update set buffer_key = excluded.buffer_key, updated_at = now()`;
      return json({ ok: true });
    }

    if (!active(a)) return json({ error: { code: "no_plan", message: "Start your free trial to use Bolt." } }, 402);

    // Owner-only, separately gated autonomous marketing. No Buffer fallback.
    if (String(body.action || "").startsWith("marketing_")) {
      if (!a.is_owner) return json({error:{code:"forbidden",message:"Marketing Autopilot is owner only."}},403);
      try { return json({result:await marketing.handle(uid,body)}); }
      catch(e:any) {
        const known = ["forbidden","bad_request","mapping_required","permission_missing","publishing_unavailable","bad_asset","duplicate","collision","paused","stale","posttitan_key","posttitan_missing","posttitan_down","posttitan_busy"];
        const code=known.includes(e?.code)?e.code:"unavailable";
        const message=code==="unavailable"?"Marketing Autopilot is unavailable. No new post was sent.":(e?.message||"The operation was blocked.");
        return json({error:{code,message}},code==="forbidden"?403:code==="unavailable"?503:400);
      }
    }

    // Owner-only pilot. Keep its metered work separate from legacy marketing quotas.
    if (String(body.action || "").startsWith("growth_")) {
      if (!a.is_owner) return json({ error: { code: "forbidden", message: "Growth is currently an owner-only pilot." } }, 403);
      try { return json({ result: await growth.handle(uid, body) }); }
      catch (e: any) {
        const code = ["forbidden", "bad_request", "not_found", "paused", "budget", "cooldown", "conflict", "limit"].includes(e?.code) ? e.code : "unavailable";
        const status = code === "forbidden" ? 403 : code === "not_found" ? 404 : ["budget", "cooldown", "limit"].includes(code) ? 429 : code === "unavailable" ? 503 : 400;
        return json({ error: { code, message: growth.publicError(e) } }, status);
      }
    }

    // PostTitan is invitation only for now, so only the owner can connect it.
    if (String(body.action || "").startsWith("pt_")) {
      if (!a.is_owner) return json({ error: { code: "forbidden", message: "PostTitan isn't open to customers yet." } }, 403);
      try { return json({ result: await posttitan.handle(uid, body) }); }
      catch (e: any) { if (!e?.status) throw e; return json({ error: { code: e.code, message: e.message } }, e.status); }
    }

    if (body.action === "ai") {
      const over = await useQuota(a, "ai");
      if (over) return json({ error: { code: "limit", message: over } }, 429);
      return json({ result: await claude(String(body.prompt || ""), body.system) });
    }

    if (body.action === "reader") {
      const fn = String(body.fn || "");
      const sig = READER[fn];
      if (!sig) return json({ error: { code: "bad_request", message: "Unknown helper." } }, 400);
      if (fn === "gen_image_to") {
        const over = await useQuota(a, "images");
        if (over) return json({ error: { code: "limit", message: over } }, 429);
      }
      const args = (Array.isArray(body.args) ? body.args : []).map((x: unknown) => (typeof x === "object" ? JSON.stringify(x) : x));
      const rows = await db.unsafe(`select reader.${fn}(${sig}) as r`, args as any[]);
      let r = rows[0]?.r;
      if (typeof r === "string") { try { r = JSON.parse(r); } catch { /* keep text */ } }
      return json({ result: r });
    }

    if (String(body.action || "").startsWith("contacts_") || String(body.action || "").startsWith("series_")) {
      const brandId = String(body.brandId || "").slice(0, 80);
      if (!brandId) return json({ error: { code: "bad_request", message: "Pick a brand first." } }, 400);
      const act = body.action;
      if (act === "contacts_list") {
        const rows = await db`select id, email, name, created_at, unsubscribed_at from public.bolt_contacts where user_id = ${uid} and brand_id = ${brandId} order by created_at desc limit 5000`;
        return json({ result: { contacts: rows, series: await seriesStats(uid, brandId) } });
      }
      if (act === "contacts_add") {
        if (body.consent !== true) return json({ error: { code: "bad_request", message: "Confirm these people agreed to get emails from this business." } }, 400);
        const list = (Array.isArray(body.contacts) ? body.contacts : []).slice(0, 5000)
          .map((c: any) => ({ email: String(c?.email || "").trim().toLowerCase().slice(0, 200), name: String(c?.name || "").trim().slice(0, 80) }))
          .filter((c: any) => EMAIL_RE.test(c.email));
        const have = (await db`select count(*)::int n from public.bolt_contacts where user_id = ${uid} and brand_id = ${brandId}`)[0].n;
        if (have + list.length > 5000) return json({ error: { code: "bad_request", message: "Each brand can have up to 5,000 contacts." } }, 400);
        let added = 0;
        for (const c of list) {
          const r = await db`insert into public.bolt_contacts(user_id, brand_id, email, name) values (${uid}, ${brandId}, ${c.email}, ${c.name}) on conflict (user_id, brand_id, email) do nothing returning id`;
          if (r.length) { added++; await db`insert into public.bolt_series_members(series_id, contact_id) select id, ${r[0].id} from public.bolt_series where user_id = ${uid} and brand_id = ${brandId} and status = 'active' and auto_join on conflict do nothing`; }
        }
        return json({ result: { added, skipped: list.length - added, invalid: (body.contacts || []).length - list.length } });
      }
      if (act === "contacts_remove") {
        const ids = (Array.isArray(body.ids) ? body.ids : []).map(String).filter((x: string) => /^[0-9a-f-]{36}$/.test(x)).slice(0, 5000);
        if (ids.length) await db`delete from public.bolt_contacts where user_id = ${uid} and brand_id = ${brandId} and id in ${db(ids)}`;
        return json({ ok: true });
      }
      const emailsIn = (Array.isArray(body.emails) ? body.emails : []).slice(0, 10).map((m: any, i: number) => ({
        sendDay: Math.max(0, Math.min(90, parseInt(m?.sendDay) || (i ? i * 3 : 0))), subject: String(m?.subject || "").slice(0, 150), preview: String(m?.preview || "").slice(0, 200), body: String(m?.body || "").slice(0, 6000),
      })).filter((m: any) => m.subject && m.body);
      const fromName = cleanName(body.fromName), address = String(body.address || "").trim().slice(0, 200);
      const replyTo = EMAIL_RE.test(String(body.replyTo || "").trim()) ? String(body.replyTo).trim() : u.user.email;
      const color = /^#[0-9a-f]{6}$/i.test(String(body.color || "")) ? body.color : "#2F5BFF";
      if (act === "series_test") {
        if (!emailsIn.length || !fromName || !address) return json({ error: { code: "bad_request", message: "Add the business name, its mailing address and at least one email." } }, 400);
        if (!(await mailQuota(uid, "series_test", 30))) return json({ error: { code: "rate_limited", message: "That's a lot of test emails today. Try again tomorrow." } }, 429);
        const sr = { from_name: fromName, address, reply_to: replyTo, color };
        const step = Math.max(0, Math.min(emailsIn.length - 1, parseInt(body.step) || 0));
        await sendSeriesMail(sr, { ...emailsIn[step], subject: "[Test] " + emailsIn[step].subject }, { id: "00000000-0000-0000-0000-000000000000", email: u.user.email, name: "" });
        await db`insert into public.bolt_alerts_sent(user_id, kind, ref) values (${uid}, 'series_test', ${String(Date.now())})`;
        return json({ result: { to: u.user.email } });
      }
      if (act === "series_start") {
        if (!emailsIn.length) return json({ error: { code: "bad_request", message: "Add at least one email." } }, 400);
        if (!fromName || address.length < 8) return json({ error: { code: "bad_request", message: "Add the business name and its mailing address. The law requires an address in marketing emails." } }, 400);
        const n = (await db`select count(*)::int n from public.bolt_contacts where user_id = ${uid} and brand_id = ${brandId} and unsubscribed_at is null`)[0].n;
        if (!n) return json({ error: { code: "bad_request", message: "Add some contacts first." } }, 400);
        const sr = (await db`insert into public.bolt_series(user_id, brand_id, name, emails, from_name, reply_to, address, color, auto_join)
          values (${uid}, ${brandId}, ${String(body.name || "Email series").slice(0, 100)}, ${db.json(emailsIn)}, ${fromName}, ${replyTo}, ${address}, ${color}, ${body.autoJoin !== false}) returning id`)[0];
        await db`insert into public.bolt_series_members(series_id, contact_id) select ${sr.id}, id from public.bolt_contacts where user_id = ${uid} and brand_id = ${brandId} and unsubscribed_at is null on conflict do nothing`;
        return json({ result: { id: sr.id, members: n } });
      }
      if (["series_pause", "series_resume", "series_stop"].includes(act)) {
        const st = act === "series_pause" ? "paused" : act === "series_resume" ? "active" : "stopped";
        const sid = String(body.id || "");
        if (!/^[0-9a-f-]{36}$/i.test(sid)) return json({ error: { code: "bad_request", message: "Missing series." } }, 400);
        await db`update public.bolt_series set status = ${st} where id = ${sid} and user_id = ${uid} and status <> 'stopped'`;
        return json({ result: { series: await seriesStats(uid, brandId) } });
      }
      return json({ error: { code: "bad_request", message: "Unknown action." } }, 400);
    }

    if (body.action === "agency_get" || body.action === "agency_set") {
      if (!(a.is_owner || ["agency", "dfy"].includes(a.plan))) return json({ error: { code: "forbidden", message: "Your own branding is part of the Agency plan." } }, 403);
      if (body.action === "agency_set") {
        const name = cleanName(body.name), color = /^#[0-9a-f]{6}$/i.test(String(body.color || "")) ? String(body.color) : "";
        const cur = (await db`select logo_url, logo_b64, logo_mime from public.bolt_agency where user_id = ${uid}`)[0] || {};
        let logo = body.keep_logo ? (cur.logo_url || "") : "", b64: string | null = body.keep_logo ? (cur.logo_b64 || null) : null, mime = cur.logo_mime || "image/png";
        if (body.logo_b64) {
          b64 = String(body.logo_b64).replace(/^data:[^,]+,/, "");
          if (b64.length > 600000 || !/^[A-Za-z0-9+/=]+$/.test(b64)) return json({ error: { code: "bad_request", message: "That logo is too big. Use a smaller PNG or JPG." } }, 400);
          mime = body.logo_mime === "image/jpeg" ? "image/jpeg" : "image/png";
          logo = MEDIA_URL + "ag" + uid.replace(/-/g, "").slice(0, 20) + Date.now().toString(36) + ".jpg";
        }
        const reply = EMAIL_RE.test(String(body.reply_to || "").trim()) ? String(body.reply_to).trim() : "";
        const site = String(body.website || "").trim().replace(/[<>"'\s]/g, "").slice(0, 120);
        await db`insert into public.bolt_agency(user_id, name, logo_url, logo_b64, logo_mime, color, reply_to, website, updated_at) values (${uid}, ${name}, ${logo}, ${b64}, ${mime}, ${color}, ${reply}, ${site}, now())
                 on conflict (user_id) do update set name = excluded.name, logo_url = excluded.logo_url, logo_b64 = excluded.logo_b64, logo_mime = excluded.logo_mime, color = excluded.color, reply_to = excluded.reply_to, website = excluded.website, updated_at = now()`;
        if (logo && b64) await keepLogo({ logo_url: logo, logo_b64: b64, logo_mime: mime });
      }
      const r = await db`select name, logo_url, color, reply_to, website from public.bolt_agency where user_id = ${uid}`;
      return json({ result: r[0] || null });
    }

    if (body.action === "local_events") {
      const where = String(body.location || "").trim().slice(0, 120);
      if (!where) return json({ error: { code: "bad_request", message: "Add the business's city in Brands first." } }, 400);
      const d = (x: unknown) => /^\d{4}-\d{2}-\d{2}$/.test(String(x)) ? String(x) : "";
      const from = d(body.from) || new Date().toISOString().slice(0, 10), to = d(body.to) || new Date(Date.now() + 45 * 864e5).toISOString().slice(0, 10);
      const q1 = await useQuota(a, "ai"); if (q1) return json({ error: { code: "limit", message: q1 } }, 429);
      return json({ result: { events: await findEvents(where, String(body.industry || "").slice(0, 80), from, to) } });
    }

    if (body.action === "ai_check") {
      const qs = (Array.isArray(body.questions) ? body.questions : []).map((x: unknown) => String(x || "").trim().slice(0, 200)).filter(Boolean).slice(0, 3);
      if (!qs.length) return json({ error: { code: "bad_request", message: "Add at least one question." } }, 400);
      const name = String(body.name || "").trim().toLowerCase(), domain = String(body.domain || "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");
      const q1 = await useQuota(a, "ai"); if (q1) return json({ error: { code: "limit", message: q1 } }, 429);
      const norm = (x: string) => x.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
      const nn = norm(name).replace(/\b(llc|inc|co|company|the)\b/g, "").replace(/\s+/g, " ").trim();
      const res = await Promise.all(qs.map((q: string) => aiAsk(q).catch((e) => ({ q, answer: "", recommended: [], sources: [], error: e?.message || "failed" }))));
      for (const r of res as any[]) {
        const hay = norm(r.answer + " " + r.recommended.join(" "));
        const src = r.sources.map((s: any) => (s.title + " " + s.uri).toLowerCase()).join(" ");
        r.rank = r.recommended.findIndex((x: string) => nn && norm(x).includes(nn)) + 1;
        r.mentioned = !!((nn && hay.includes(nn)) || (domain && (hay.includes(norm(domain)) || src.includes(domain))));
      }
      return json({ result: { checked: new Date().toISOString(), results: res } });
    }

    if (body.action === "send_report") {
      const to = String(body.to || "").trim().slice(0, 200);
      if (!EMAIL_RE.test(to)) return json({ error: { code: "bad_request", message: "Enter a valid email address." } }, 400);
      const rep = body.report || {};
      if (!(await mailQuota(uid, "report", 25))) return json({ error: { code: "rate_limited", message: "You've sent 25 reports today. Try again tomorrow." } }, 429);
      const note = String(body.note || "").slice(0, 1500);
      const ag = await agencyFor(uid);
      const who = u.user.email || "your marketing team";
      const html = reportHtml(rep, note, who, ag);
      const text = `${rep.brand} marketing report, ${rep.period}\n\n${note ? note + "\n\n" : ""}${Object.entries(rep.totals || {}).map(([k, v]) => `${k}: ${v}`).join("\n")}\n\n${(rep.tips || []).map((t: string) => "- " + t).join("\n")}\n\n${ag ? "Prepared by " + ag.name : "Sent by " + who + " using Bolt"}.`;
      const replyTo = ag && EMAIL_RE.test(ag.reply_to || "") ? ag.reply_to : who;
      await sendMail(to, `${String(rep.brand || "Your").slice(0, 80)} marketing report: ${String(rep.period || "").slice(0, 40)}`, html, text, replyTo, ag ? `${cleanName(ag.name) || "Bolt"} <hello@mail.profitharborai.com>` : MAIL_FROM);
      await db`insert into public.bolt_alerts_sent(user_id, kind, ref) values (${uid}, 'report', ${to + ":" + Date.now()})`;
      return json({ ok: true });
    }

    if (body.action === "tts") {
      const text = String(body.text || "").trim().slice(0, 600);
      if (!text) return json({ error: { code: "bad_request", message: "Nothing to read." } }, 400);
      const voice = ["Puck", "Aoede", "Kore", "Charon", "Leda", "Fenrir"].includes(body.voice) ? body.voice : "Puck";
      const over = await useQuota(a, "ai");
      if (over) return json({ error: { code: "limit", message: over } }, 429);
      return json({ result: await speak(text, voice, String(body.style || "")) });
    }

    if (body.action === "search_businesses") {
      const what = String(body.what || "").trim().slice(0, 60), where = String(body.where || "").trim().slice(0, 80);
      if (!what || !where) return json({ error: { code: "bad_request", message: "Type what kind of business and where." } }, 400);
      const over = await useQuota(a, "ai");
      if (over) return json({ error: { code: "limit", message: over } }, 429);
      return json({ result: await findBusinesses(what, where) });
    }

    // ----- Brand websites (WordPress) -----
    if (body.action === "site_list") {
      const rows = await db`select brand_id, kind, site_url, username, site_name from public.bolt_sites where user_id = ${uid}`;
      return json({ result: rows });
    }
    if (body.action === "site_set") {
      const brandId = String(body.brandId || "").slice(0, 80);
      if (!brandId) return json({ error: { code: "bad_request", message: "Pick a brand first." } }, 400);
      if (body.remove) {
        await db`delete from public.bolt_sites where user_id = ${uid} and brand_id = ${brandId}`;
        return json({ ok: true });
      }
      if (body.kind === "github") {
        if (!a.is_owner) return json({ error: { code: "forbidden", message: "Only the Bolt owner can post to profitharborai.com." } }, 403);
        await gh("GET", "");
        await db`insert into public.bolt_sites(user_id, brand_id, kind, site_url, username, app_password, site_name, updated_at)
                 values (${uid}, ${brandId}, 'github', ${BLOG_URL}, 'github', '', 'profitharborai.com/blog', now())
                 on conflict (user_id, brand_id) do update set kind = 'github', site_url = excluded.site_url, username = 'github', app_password = '', site_name = excluded.site_name, updated_at = now()`;
        return json({ result: { site_url: BLOG_URL, username: "github", site_name: "profitharborai.com/blog" } });
      }
      const site = { site_url: wpSiteUrl(String(body.url || "")), username: String(body.username || "").trim().slice(0, 120), app_password: String(body.password || "").trim().slice(0, 120) };
      if (!site.username || !site.app_password) return json({ error: { code: "bad_request", message: "Type your WordPress username and the application password." } }, 400);
      const me = await wpCall(site, "users/me?context=edit");
      const caps = me?.capabilities || {};
      if (!caps.publish_posts) throw { code: "wp_forbidden", message: "That WordPress user isn't allowed to publish posts. Use an Administrator, Editor or Author account." };
      let siteName = "";
      try {
        const r = await fetch(`${site.site_url}/wp-json`, { signal: AbortSignal.timeout(10000) });
        siteName = String((await r.json())?.name || "").slice(0, 120);
      } catch { /* optional */ }
      await db`insert into public.bolt_sites(user_id, brand_id, kind, site_url, username, app_password, site_name, updated_at)
               values (${uid}, ${brandId}, 'wordpress', ${site.site_url}, ${site.username}, ${site.app_password}, ${siteName || null}, now())
               on conflict (user_id, brand_id) do update set site_url = excluded.site_url, username = excluded.username,
               app_password = excluded.app_password, site_name = excluded.site_name, updated_at = now()`;
      return json({ result: { site_url: site.site_url, username: site.username, site_name: siteName } });
    }
    if (body.action === "site_post") {
      const site = await wpSite(uid, String(body.brandId || ""));
      const status = ["publish", "future", "draft"].includes(body.status) ? body.status : "draft";
      if (site.kind === "github") {
        if (!a.is_owner) return json({ error: { code: "forbidden", message: "Only the Bolt owner can post to profitharborai.com." } }, 403);
        let base = String(body.slug || body.title || "post").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 70) || "post";
        let slug = base;
        for (let i = 2; (await db`select 1 from public.bolt_blog_posts where slug = ${slug}`).length; i++) slug = `${base}-${i}`;
        let when: Date | null = null;
        if (status === "future") {
          when = new Date(String(body.when || ""));
          if (isNaN(+when) || +when < Date.now() + 60000) return json({ error: { code: "bad_request", message: "Pick a time in the future." } }, 400);
        }
        const st = status === "publish" ? "published" : status === "future" ? "scheduled" : "draft";
        const rows = await db`insert into public.bolt_blog_posts(slug, user_id, brand_id, title, description, keyword, html, cover_b64, status, publish_at, published_at)
          values (${slug}, ${uid}, ${site.brand_id}, ${String(body.title || "").slice(0, 200)}, ${String(body.excerpt || "").slice(0, 300)}, ${String(body.keyword || "").slice(0, 120)},
                  ${String(body.html || "")}, ${body.imageB64 ? String(body.imageB64) : null}, ${st}, ${when}, ${st === "published" ? new Date() : null}) returning *`;
        if (st === "published") {
          try { await blogSync(rows); } catch (e) { await db`delete from public.bolt_blog_posts where slug = ${slug}`; throw e; }
        }
        const link = `${BLOG_URL}/${slug}/`;
        return json({ result: { id: slug, link, status: st === "published" ? "publish" : status, date: when ? when.toISOString() : null, edit: link, kind: "github" } });
      }
      const post: Record<string, unknown> = {
        title: String(body.title || "").slice(0, 200),
        content: String(body.html || ""),
        excerpt: String(body.excerpt || "").slice(0, 400),
        status,
      };
      if (body.slug) post.slug = String(body.slug).toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80);
      if (status === "future") {
        const when = new Date(String(body.when || ""));
        if (isNaN(+when) || +when < Date.now() + 60000) return json({ error: { code: "bad_request", message: "Pick a time in the future." } }, 400);
        post.date_gmt = when.toISOString().slice(0, 19);
      }
      if (body.imageB64) {
        try {
          const bytes = Uint8Array.from(atob(String(body.imageB64)), (c) => c.charCodeAt(0));
          const name = `${(post.slug as string) || "bolt-post"}.jpg`;
          const media = await wpCall(site, "media", { method: "POST", headers: { "Content-Type": "image/jpeg", "Content-Disposition": `attachment; filename="${name}"` }, body: bytes });
          if (media?.id) {
            post.featured_media = media.id;
            try { await wpCall(site, `media/${media.id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ alt_text: post.title }) }); } catch { /* optional */ }
          }
        } catch (e) { console.error("featured image", e); }
      }
      const isUpdate = Number(body.postId) > 0;
      const r = await wpCall(site, isUpdate ? `posts/${Number(body.postId)}` : "posts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(post) });
      return json({ result: { id: r.id, link: r.link, status: r.status, date: r.date_gmt ? r.date_gmt + "Z" : null, edit: `${site.site_url}/wp-admin/post.php?post=${r.id}&action=edit` } });
    }
    if (body.action === "site_unpost") {
      const site = await wpSite(uid, String(body.brandId || ""));
      if (site.kind === "github") {
        const slug = String(body.postId || "");
        const r = await db`delete from public.bolt_blog_posts where slug = ${slug} and user_id = ${uid} returning status`;
        if (r[0]?.status === "published") await blogSync([], [slug]);
        return json({ ok: true });
      }
      const id = Number(body.postId);
      if (!(id > 0)) return json({ error: { code: "bad_request", message: "Missing post." } }, 400);
      await wpCall(site, `posts/${id}`, { method: "DELETE" });
      return json({ ok: true });
    }

    if (body.action === "buffer") {
      const key = await bufferKey(uid);
      if (!key) return json({ error: { code: "buffer_missing", message: "Add your Buffer API key in Settings to post." } }, 400);
      return json({ result: await bufferGQL(key, String(body.query || ""), body.variables || {}) });
    }

    return json({ error: { code: "bad_request", message: "Unknown action." } }, 400);
  } catch (e: any) {
    console.error(e);
    return json({ error: { code: e?.code || "server", message: e?.message || String(e) } }, 500);
  }
});
