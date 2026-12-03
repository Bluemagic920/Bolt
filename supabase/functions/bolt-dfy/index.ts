// Bolt Done-For-You: makes running $299 clients easy for the owner.
//  - Client: intake form (intake_get / intake_submit)
//  - Owner: client dashboard (clients), work inside a client's account (act_as), send the approval link (send_link)
//  - Timer (pg_cron, x-alerts-key): welcome email, plan next month's posts, email the approval link, monthly report
import postgres from "npm:postgres@3.4.5";
import { createClient } from "npm:@supabase/supabase-js@2";

const db = postgres(Deno.env.get("SUPABASE_DB_URL")!, { max: 3, prepare: false });
const auth = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!);
const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info, x-alerts-key",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const err = (message: string, status = 400) => json({ error: { message } }, status);
const APP = "https://bolt.profitharborai.com/app/";
const REVIEW_URL = "https://bolt.profitharborai.com/review/?t=";
const FROM = "ProfitHarbor AI <hello@mail.profitharborai.com>";
const SUPPORT = "support@profitharborai.com";
const EMAIL_RE = /^[^@\s<>,;"']+@[^@\s<>,;"']+\.[a-z]{2,}$/i;
const hx = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const live = (a: any) => a && (a.status === "active" || (a.status === "trialing" && (!a.trial_ends || new Date(a.trial_ends) > new Date())));

// ---------- dates (Arizona: no daylight saving) ----------
const phx = () => new Date(Date.now() - 7 * 3600 * 1000);
const ymd = (d: Date) => d.toISOString().slice(0, 10);
const monthKey = (d: Date) => d.toISOString().slice(0, 7);
function nextMonth() { const d = phx(); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)); }
function prevMonth() { const d = phx(); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1)); }
const monthName = (d: Date) => d.toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });

// ---------- email ----------
async function send(to: string, subject: string, html: string, text: string, replyTo = SUPPORT, from = FROM) {
  const key = Deno.env.get("RESEND_API_KEY");
  if (!key) throw new Error("RESEND_API_KEY missing");
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from, to: [to], reply_to: replyTo, subject, html, text }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j?.message || `Resend ${r.status}`);
  return j.id;
}
function shell(title: string, body: string, button: string, url: string, brand?: any) {
  const c = brand && /^#[0-9a-f]{6}$/i.test(brand.color || "") ? brand.color : "#2F5BFF";
  const head = brand?.logo_url && /^https:/.test(brand.logo_url) ? `<img src="${hx(brand.logo_url)}" alt="${hx(brand.name)}" height="36" style="height:36px;max-width:180px">` : `<b style="font-size:20px">${hx(brand?.name || "ProfitHarbor AI")}</b>`;
  return `<!doctype html><html><body style="margin:0;background:#EAF2FF;font-family:Arial,Helvetica,sans-serif;color:#1B2A6B"><table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#fff;border-radius:20px;overflow:hidden;border-top:6px solid ${c}">
<tr><td style="padding:20px 26px 0">${head}</td></tr>
<tr><td style="padding:18px 26px 6px"><h1 style="margin:0 0 12px;font-size:23px;line-height:1.25">${hx(title)}</h1>${body}</td></tr>
${button ? `<tr><td style="padding:10px 26px 28px"><a href="${url}" style="display:inline-block;background:${c};color:#fff;text-decoration:none;font-weight:700;padding:13px 26px;border-radius:999px">${hx(button)}</a></td></tr>` : ""}
</table><p style="font-size:12px;color:#5468A8;max-width:540px;margin:14px auto 0">Questions? Just reply to this email.</p></td></tr></table></body></html>`;
}
const P = (t: string) => `<p style="margin:0 0 12px;font-size:16px;line-height:1.55">${t}</p>`;
async function ownerBrand() {
  const r = await db`select g.name, g.logo_url, g.color, g.website, g.reply_to, a.email from public.bolt_accounts a left join public.bolt_agency g on g.user_id = a.user_id where a.is_owner order by a.created_at limit 1`;
  const o = r[0] || {};
  return { name: o.name || "ProfitHarbor AI", logo_url: o.logo_url || "", color: o.color || "#2F5BFF", website: o.website || "profitharborai.com", reply_to: EMAIL_RE.test(o.reply_to || "") ? o.reply_to : SUPPORT, owner_email: o.email || "" };
}
async function ownerEmails() { return (await db`select coalesce(a.email, u.email) as email from public.bolt_accounts a join auth.users u on u.id = a.user_id where a.is_owner`).map((r: any) => r.email).filter(Boolean); }

// ---------- data helpers ----------
async function brandsOf(uid: string) { return (await db`select id, data from public.bolt_docs where user_id = ${uid} and col = 'brands'`).map((r: any) => ({ ...r.data, id: r.id })); }
async function clientEmail(uid: string) {
  const r = (await db`select coalesce(d.intake->>'contact', '') as contact, coalesce(a.email, u.email) as email from public.bolt_accounts a join auth.users u on u.id = a.user_id left join public.bolt_dfy d on d.user_id = a.user_id where a.user_id = ${uid}`)[0] || {};
  return EMAIL_RE.test(r.contact || "") ? r.contact : r.email;
}
function rid() { const b = new Uint8Array(9); crypto.getRandomValues(b); return Array.from(b, (x) => x.toString(36).padStart(2, "0")).join("").slice(0, 14); }
function newToken() { const b = new Uint8Array(18); crypto.getRandomValues(b); return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); }
async function shareUrl(uid: string, brandId: string) {
  const r = await db`select token from public.bolt_shares where user_id = ${uid} and brand_id = ${brandId} and not revoked order by created_at desc limit 1`;
  if (r[0]) return REVIEW_URL + r[0].token;
  const t = newToken();
  await db`insert into public.bolt_shares(token, user_id, brand_id) values (${t}, ${uid}, ${brandId})`;
  return REVIEW_URL + t;
}

// ---------- AI planning (server copy of "Plan my month") ----------
const NORMS: Record<string, string> = { Instagram: "Caption 60-140 words, short lines and line breaks, warm and visual, 5-9 relevant hashtags.", Facebook: "40-90 words, conversational, ask a question or give a clear next step, 0-3 hashtags.", LinkedIn: "90-180 words, insight or lesson first, professional but human, 3 hashtags.", X: "Under 260 characters including hashtags, punchy, 0-2 hashtags.", TikTok: "Caption under 150 characters with a strong hook, 3-5 hashtags; also suggest the on-screen hook text.", "Google Business": "80-150 words, local and practical, mention the area if known, no hashtags, end with a clear action." };
const PLATFORMS = Object.keys(NORMS);
const list = (x: unknown) => (Array.isArray(x) ? x : []).map(String).filter(Boolean).join("; ");
function brief(b: any, intake: any) {
  return `BRAND: ${b.name}${b.tagline ? " — " + b.tagline : ""}
About: ${b.summary || ""}
Industry: ${b.industry || ""}${b.location ? " | Location: " + b.location : ""}
Voice: ${list(b.voice?.adjectives)}. ${b.voice?.description || ""}
Audience: ${list(b.audience)}
Offers: ${list(b.offers)}
Products: ${(b.products || []).map((p: any) => p.name + (p.price ? " (" + p.price + ")" : "")).join("; ") || "n/a"}
What makes them different: ${list(b.usps)}
Calls to action: ${list(b.ctas)}
SEO keywords: ${list(b.keywords)}
Content themes: ${list(b.pillars)}
Avoid: ${list(b.donts)}${intake?.avoid ? "; " + intake.avoid : ""}
Website: ${b.url || ""}${b.phone ? " | Phone: " + b.phone : ""}
${intake?.goals ? "CLIENT'S GOALS: " + intake.goals : ""}
${intake?.promos ? "PROMOTIONS / NEWS THEY WANT MENTIONED: " + intake.promos : ""}
${b.learned ? "WHAT HAS WORKED BEST LATELY (lean into it): " + b.learned : ""}
RULES: Write in the brand's voice. Never invent prices, discounts, reviews, testimonials, awards, statistics or guarantees that are not in this brief. Plain, human language; no clichés like "elevate" or "unlock".`;
}
const GRAPHIC = `"graphic":{"template":"showcase|photo|split|statement|tips|question","imageId":"a photo id from the list or ''","headline":"max 8 words","sub":"max 16 words; for tips: 3 short items separated by |","cta":"2-4 words"}`;
async function claude(prompt: string) {
  const key = Deno.env.get("ANTHROPIC_API_KEY");
  if (!key) throw new Error("ANTHROPIC_API_KEY missing");
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST", headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: "claude-sonnet-5-5", max_tokens: 9000, system: "Reply with one valid JSON value only. No explanation, no markdown, no code fences.", messages: [{ role: "user", content: prompt }] }),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(j?.error?.message || "AI error");
  const t = (j.content || []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("").trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  return JSON.parse(t.slice(t.search(/[\[{]/)));
}
function slotsFor(month: Date, perWeek: number, plats: string[]) {
  const days = ({ 3: [1, 3, 5], 5: [1, 2, 3, 4, 5], 7: [0, 1, 2, 3, 4, 5, 6] } as any)[perWeek] || [1, 3, 5];
  const out: { date: string; platform: string }[] = [];
  const d = new Date(month);
  while (d.getUTCMonth() === month.getUTCMonth()) { if (days.includes(d.getUTCDay())) out.push({ date: ymd(d), platform: plats[out.length % plats.length] }); d.setUTCDate(d.getUTCDate() + 1); }
  return out;
}
// Writes up to 7 posts per call so each run stays well inside the time limit. Returns true when the month is fully planned.
async function planStep(uid: string, b: any, intake: any, month: Date) {
  const mk = monthKey(month);
  await db`insert into public.bolt_dfy_runs(user_id, brand_id, kind, month) values (${uid}, ${b.id}, 'plan', ${mk}) on conflict do nothing`;
  const run = (await db`select * from public.bolt_dfy_runs where user_id = ${uid} and brand_id = ${b.id} and kind = 'plan' and month = ${mk}`)[0];
  if (run.done_at) return true;
  let plats = PLATFORMS.filter((p) => b.channels && b.channels[p] && b.channels[p] !== "none");
  if (!plats.length) plats = (Array.isArray(intake?.platforms) ? intake.platforms : []).filter((p: string) => PLATFORMS.includes(p));
  if (!plats.length) plats = ["Instagram", "Facebook"];
  const slots = slotsFor(month, Number(intake?.perWeek) || 3, plats);
  const done = Number(run.info?.done || 0), used: string[] = run.info?.hooks || [];
  const batch = slots.slice(done, done + 7);
  if (batch.length) {
    const imgs = await db`select id, data->>'kind' as kind, data->>'name' as name from public.bolt_docs where user_id = ${uid} and col = 'images' and data->>'brandId' = ${b.id} and coalesce(data->>'kind','') <> 'post' limit 20`;
    const holidays = holidayList(month);
    const pr = `${brief(b, intake)}\nPHOTOS AVAILABLE (use the id exactly, or "" for none):\n${imgs.map((i: any) => `${i.id}: ${i.name || i.kind || "photo"}`).join("\n") || "none"}\n\nTASK: Write one social post for each slot below, keeping the slot's date and platform. Rotate through the content themes; about half the posts should feature products when photos exist. Dates worth using where they fit the brand (post a day or two before, not after): ${holidays}.\nPlatform rules: ${[...new Set(batch.map((s) => s.platform))].map((p) => p + ": " + NORMS[p]).join(" ")}\n${used.length ? "Do NOT repeat these earlier hooks: " + used.join(" | ") : ""}\nSLOTS:\n${batch.map((s) => s.date + " " + s.platform).join("\n")}\nReply with only a JSON array of {"date":"YYYY-MM-DD","platform":"","pillar":"","hook":"","caption":"","hashtags":["#tag"],${GRAPHIC}}`;
    const res = await claude(pr);
    const arr = Array.isArray(res) ? res : [];
    const ids = new Set(imgs.map((i: any) => i.id));
    for (const [j, s] of batch.entries()) {
      const x = arr.find((y: any) => y?.date === s.date) || arr[j];
      if (!x) continue;
      const g = x.graphic && typeof x.graphic === "object" ? x.graphic : {};
      if (!ids.has(g.imageId)) g.imageId = "";
      const id = rid();
      const post = { id, brandId: b.id, date: s.date, time: "10:00", platform: s.platform, pillar: String(x.pillar || ""), hook: String(x.hook || ""), caption: String(x.caption || ""), hashtags: (Array.isArray(x.hashtags) ? x.hashtags : []).map(String).slice(0, 12), graphic: g, status: "draft", dfy: mk, createdAt: Date.now() };
      await db`insert into public.bolt_docs(user_id, col, id, data, updated_at) values (${uid}, 'posts', ${id}, ${db.json(post)}, now()) on conflict (user_id, col, id) do nothing`;
      used.push(post.hook);
    }
  }
  const nd = done + batch.length;
  const fin = nd >= slots.length;
  await db`update public.bolt_dfy_runs set info = ${db.json({ done: nd, total: slots.length, hooks: used.slice(-40) })}, done_at = ${fin ? new Date() : null} where user_id = ${uid} and brand_id = ${b.id} and kind = 'plan' and month = ${mk}`;
  return fin;
}
function holidayList(month: Date) {
  const y = month.getUTCFullYear(), m = month.getUTCMonth();
  const nth = (mo: number, dow: number, n: number) => { const d = new Date(Date.UTC(y, mo, 1)); d.setUTCDate(1 + ((dow - d.getUTCDay() + 7) % 7) + (n - 1) * 7); return d; };
  const last = (mo: number, dow: number) => { const d = new Date(Date.UTC(y, mo + 1, 0)); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() - dow + 7) % 7)); return d; };
  const tg = nth(10, 4, 4);
  const all: [Date, string][] = [[new Date(Date.UTC(y, 0, 1)), "New Year's Day"], [nth(0, 1, 3), "Martin Luther King Jr. Day"], [new Date(Date.UTC(y, 1, 14)), "Valentine's Day"], [nth(1, 1, 3), "Presidents' Day"], [new Date(Date.UTC(y, 2, 17)), "St. Patrick's Day"], [new Date(Date.UTC(y, 3, 22)), "Earth Day"], [new Date(Date.UTC(y, 4, 5)), "Cinco de Mayo"], [nth(4, 0, 2), "Mother's Day"], [last(4, 1), "Memorial Day"], [nth(5, 0, 3), "Father's Day"], [new Date(Date.UTC(y, 6, 4)), "Independence Day"], [nth(8, 1, 1), "Labor Day"], [new Date(Date.UTC(y, 9, 31)), "Halloween"], [new Date(Date.UTC(y, 10, 11)), "Veterans Day"], [tg, "Thanksgiving"], [new Date(tg.getTime() + 864e5), "Black Friday"], [new Date(tg.getTime() + 2 * 864e5), "Small Business Saturday"], [new Date(tg.getTime() + 4 * 864e5), "Cyber Monday"], [new Date(Date.UTC(y, 11, 24)), "Christmas Eve"], [new Date(Date.UTC(y, 11, 25)), "Christmas Day"], [new Date(Date.UTC(y, 11, 31)), "New Year's Eve"]];
  return all.filter(([d]) => d.getUTCMonth() === m).map(([d, n]) => ymd(d) + " " + n).join("; ") || "none";
}

// ---------- approval link email ----------
async function sendLink(uid: string, b: any, month: Date) {
  const mk = monthKey(month), url = await shareUrl(uid, b.id), to = await clientEmail(uid), ob = await ownerBrand();
  const n = (await db`select count(*)::int n from public.bolt_docs where user_id = ${uid} and col = 'posts' and data->>'brandId' = ${b.id} and data->>'date' like ${mk + "%"}`)[0].n;
  const subject = `Your ${monthName(month)} posts for ${b.name} are ready`;
  await send(to, subject, shell(subject, P(`We've planned <b>${n} posts</b> for ${hx(b.name)} in ${monthName(month)}.`) + P("Take a look and tap <b>Approve</b> on the ones you like, or tell us what to change. It takes about five minutes, and you don't need to sign in.") + P("Posts you don't get to by the start of the month stay on hold until you approve them."), "Review my posts", url, ob),
    `We've planned ${n} posts for ${b.name} in ${monthName(month)}. Review them here: ${url}`, ob.reply_to, `${ob.name} <hello@mail.profitharborai.com>`);
  await db`insert into public.bolt_dfy_runs(user_id, brand_id, kind, month, link_sent_at) values (${uid}, ${b.id}, 'plan', ${mk}, now()) on conflict (user_id, brand_id, kind, month) do update set link_sent_at = now()`;
  return { to, url, n };
}

// ---------- monthly report ----------
async function bufferGQL(key: string, query: string, variables: Record<string, unknown> = {}) {
  for (const authz of [`Bearer ${key}`, key]) {
    const r = await fetch("https://api.buffer.com", { method: "POST", headers: { Authorization: authz, "Content-Type": "application/json" }, body: JSON.stringify({ query, variables }) });
    const j: any = await r.json().catch(() => ({}));
    if (r.status === 401 || r.status === 403 || j?.errors?.some((e: any) => e?.extensions?.code === "UNAUTHENTICATED")) continue;
    if (j.errors?.length) throw new Error(j.errors.map((e: any) => e.message).join("; "));
    return j.data;
  }
  throw new Error("Buffer didn't accept the API key.");
}
const MET: Record<string, string> = { reach: "People reached", impressions: "Times seen", views: "Video views", reactions: "Likes", comments: "Comments", shares: "Shares", clicks: "Link clicks" };
async function reportFor(uid: string, b: any, month: Date) {
  const key = (await db`select buffer_key from public.bolt_secrets where user_id = ${uid}`)[0]?.buffer_key;
  const chans = Object.values(b.channels || {}).filter((v: any) => v && v !== "none") as string[];
  let posts: any[] = [];
  if (key && chans.length) {
    const acc = await bufferGQL(key, "query { account { organizations { id } } }");
    const org = acc?.account?.organizations?.[0]?.id;
    const end = new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 1) - 1);
    const d = await bufferGQL(key, `query($i:PostsInput!){ posts(input:$i, first:100){ edges{ node{ id text sentAt channelService assets{ type source thumbnail } metrics{ type value } } } } }`,
      { i: { organizationId: org, filter: { channelIds: [...new Set(chans)], status: ["sent"], dueAt: { start: month.toISOString(), end: end.toISOString() } } } });
    posts = (d?.posts?.edges || []).map((e: any) => e.node).filter(Boolean).map((p: any) => { const m: any = {}; (p.metrics || []).forEach((x: any) => m[x.type] = x.value); return { ...p, m, eng: (m.reactions || 0) + (m.comments || 0) * 2 + (m.shares || 0) * 3 + (m.clicks || 0) }; });
  }
  const totals: Record<string, number> = { "Posts published": posts.length };
  for (const k of Object.keys(MET)) { const v = Math.round(posts.reduce((a, p) => a + (p.m[k] || 0), 0)); if (v > 0) totals[MET[k]] = v; }
  const svc = (s: string) => ({ instagram: "Instagram", facebook: "Facebook", linkedin: "LinkedIn", twitter: "X", tiktok: "TikTok", google: "Google Business" } as any)[Object.keys({ instagram: 1, facebook: 1, linkedin: 1, twitter: 1, tiktok: 1, google: 1 }).find((k) => String(s || "").toLowerCase().includes(k)) || ""] || s;
  const top = [...posts].sort((a, c) => c.eng - a.eng).slice(0, 3).map((p) => ({ platform: svc(p.channelService), date: new Date(p.sentAt).toLocaleDateString("en-US", { month: "short", day: "numeric" }), text: String(p.text || "").slice(0, 160), stats: Object.keys(MET).filter((k) => p.m[k]).slice(0, 3).map((k) => `${Math.round(p.m[k])} ${MET[k].toLowerCase()}`).join(", "), image: (p.assets || []).map((a: any) => a.thumbnail || a.source).find((u: string) => /^https:/.test(u || "")) || "" }));
  const tips = String(b.learned || "").split(/(?<=\.)\s+/).filter(Boolean).slice(0, 5);
  const next = (await db`select count(*)::int n from public.bolt_docs where user_id = ${uid} and col = 'posts' and data->>'brandId' = ${b.id} and data->>'date' >= ${ymd(phx())} and data->>'status' in ('approved','scheduled')`)[0].n;
  return { brand: b.name, period: monthName(month), totals, top, tips, next };
}
function reportHtml(rep: any, ag: any) {
  const c = /^#[0-9a-f]{6}$/i.test(ag.color || "") ? ag.color : "#2F5BFF";
  const cells = Object.entries(rep.totals).map(([k, v]) => `<td style="padding:6px;width:25%"><div style="background:#EAF2FF;border-radius:14px;padding:12px"><div style="font-size:24px;font-weight:700;color:${c}">${hx(Number(v).toLocaleString("en-US"))}</div><div style="font-size:13px;font-weight:700;color:#1B2A6B">${hx(k)}</div></div></td>`);
  const rows: string[] = []; for (let i = 0; i < cells.length; i += 4) rows.push(`<tr>${cells.slice(i, i + 4).join("")}</tr>`);
  const top = rep.top.map((p: any) => `<tr><td style="padding:8px 0;border-top:1px solid #D3E1FB">${p.image ? `<img src="${hx(p.image)}" width="64" height="64" style="float:left;margin-right:12px;border-radius:10px;object-fit:cover" alt="">` : ""}<b>${hx(p.platform)} · ${hx(p.date)}</b><br><span style="font-size:14px">${hx(p.text)}</span><br><span style="font-size:13px;color:#5468A8">${hx(p.stats || "")}</span></td></tr>`).join("");
  const tips = rep.tips.map((t: string) => `<li style="margin:4px 0">${hx(t)}</li>`).join("");
  return `<!doctype html><html><body style="margin:0;background:#EAF2FF;font-family:Arial,Helvetica,sans-serif;color:#1B2A6B"><table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#fff;border-radius:20px;overflow:hidden">
<tr><td style="padding:16px 24px;border-bottom:1px solid #D3E1FB">${ag.logo_url ? `<img src="${hx(ag.logo_url)}" alt="${hx(ag.name)}" height="40" style="height:40px;max-width:180px">` : `<b style="font-size:18px">${hx(ag.name)}</b>`}</td></tr>
<tr><td style="background:${c};color:#fff;padding:22px 24px"><div style="font-size:22px;font-weight:700">${hx(rep.brand)} marketing report</div><div style="font-size:15px;opacity:.9">${hx(rep.period)}</div></td></tr>
<tr><td style="padding:14px 18px"><table width="100%" cellpadding="0" cellspacing="0">${rows.join("")}</table>${rep.totals["Posts published"] ? "" : '<p style="padding:0 6px">No posts went out this month.</p>'}</td></tr>
${top ? `<tr><td style="padding:4px 24px 8px"><div style="font-size:17px;font-weight:700;margin-bottom:4px">Best posts</div><table width="100%" cellpadding="0" cellspacing="0">${top}</table></td></tr>` : ""}
${tips ? `<tr><td style="padding:8px 24px"><div style="font-size:17px;font-weight:700">What's working</div><ul style="padding-left:20px;margin:6px 0;font-size:15px">${tips}</ul></td></tr>` : ""}
<tr><td style="padding:8px 24px 24px;font-size:15px"><b>Coming up:</b> ${hx(rep.next)} posts approved and ready to go out.</td></tr>
</table><p style="font-size:12px;color:#5468A8;max-width:560px;margin:14px auto 0">Prepared by ${hx(ag.name)}${ag.website ? " · " + hx(ag.website) : ""}. Reply to this email with any questions. Numbers come from the social networks and can lag by a day.</p></td></tr></table></body></html>`;
}
async function sendReport(uid: string, b: any, month: Date) {
  const ob = await ownerBrand(), rep = await reportFor(uid, b, month), to = await clientEmail(uid);
  const text = `${rep.brand} marketing report, ${rep.period}\n\n${Object.entries(rep.totals).map(([k, v]) => `${k}: ${v}`).join("\n")}\n\n${rep.tips.map((t: string) => "- " + t).join("\n")}\n\nPrepared by ${ob.name}.`;
  await send(to, `${rep.brand} marketing report: ${rep.period}`, reportHtml(rep, ob), text, ob.reply_to, `${ob.name} <hello@mail.profitharborai.com>`);
  await db`insert into public.bolt_dfy_runs(user_id, brand_id, kind, month, done_at, info) values (${uid}, ${b.id}, 'report', ${monthKey(month)}, now(), ${db.json({ to })}) on conflict (user_id, brand_id, kind, month) do update set done_at = now(), info = excluded.info`;
  return { to };
}

// ---------- timer ----------
async function cron() {
  const out: any = { welcome: [], planned: [], links: [], reports: [], errors: [] };
  const started = Date.now();
  const clients = await db`select a.user_id, coalesce(a.email, u.email) as email, a.status, a.trial_ends, d.intake, d.submitted_at, d.welcome_sent_at
    from public.bolt_accounts a join auth.users u on u.id = a.user_id left join public.bolt_dfy d on d.user_id = a.user_id
    where a.plan = 'dfy' and not a.is_owner`;
  const ob = await ownerBrand();
  // 1) welcome + intake form, once
  for (const c of clients) {
    if (!live(c) || c.welcome_sent_at || !c.email) continue;
    try {
      const subject = `Welcome to Done-For-You, let's get you set up`;
      await send(c.email, subject, shell(subject, P("Thanks for joining! We'll handle your social media from here.") + P("First, please fill in a short form (about 3 minutes) so we know your business, your goals and anything you'd like us to promote. Sign in to Bolt and the form opens on its own.") + P("Once it's in, we'll set everything up and send your first month of posts for your OK."), "Fill in my form", APP, ob),
        `Thanks for joining Done-For-You! Please sign in to Bolt and fill in the short form: ${APP}`, ob.reply_to, `${ob.name} <hello@mail.profitharborai.com>`);
      await db`insert into public.bolt_dfy(user_id, welcome_sent_at) values (${c.user_id}, now()) on conflict (user_id) do update set welcome_sent_at = now()`;
      out.welcome.push(c.email);
    } catch (e) { out.errors.push(String((e as Error).message)); }
  }
  const day = phx().getUTCDate();
  // 2) from the 22nd: plan next month (a few posts per run), 3) on the 26th: email the approval link if you haven't yet
  if (day >= 22) {
    const nm = nextMonth(), mk = monthKey(nm);
    for (const c of clients) {
      if (!live(c) || !c.submitted_at) continue;
      for (const b of await brandsOf(c.user_id)) {
        if (Date.now() - started > 90000) return out;
        const run = (await db`select * from public.bolt_dfy_runs where user_id = ${c.user_id} and brand_id = ${b.id} and kind = 'plan' and month = ${mk}`)[0];
        try {
          if (!run?.done_at) { const fin = await planStep(c.user_id, b, c.intake, nm); out.planned.push(`${b.name}${fin ? " (done)" : ""}`); if (!fin) return out; continue; }
          if (!run.link_sent_at && day >= 26) { await sendLink(c.user_id, b, nm); out.links.push(b.name); }
        } catch (e) { out.errors.push(`${b.name}: ${(e as Error).message}`); }
      }
    }
  }
  // 4) on the 1st to 5th: last month's report
  if (day <= 5) {
    const pm = prevMonth(), mk = monthKey(pm);
    for (const c of clients) {
      if (!live(c) || !c.submitted_at) continue;
      for (const b of await brandsOf(c.user_id)) {
        if (Date.now() - started > 90000) return out;
        const run = (await db`select done_at from public.bolt_dfy_runs where user_id = ${c.user_id} and brand_id = ${b.id} and kind = 'report' and month = ${mk}`)[0];
        if (run?.done_at) continue;
        try { await sendReport(c.user_id, b, pm); out.reports.push(b.name); } catch (e) { out.errors.push(`${b.name} report: ${(e as Error).message}`); }
      }
    }
  }
  return out;
}

// ---------- owner dashboard ----------
async function clientsList() {
  const nm = monthKey(nextMonth()), pm = monthKey(prevMonth()), today = ymd(phx()), in30 = ymd(new Date(phx().getTime() + 30 * 864e5));
  const rows = await db`select a.user_id, coalesce(a.email, u.email) as email, a.status, a.trial_ends, a.created_at, d.intake, d.submitted_at, d.welcome_sent_at, d.notes,
      (select buffer_key is not null from public.bolt_secrets s where s.user_id = a.user_id) as buffer
    from public.bolt_accounts a join auth.users u on u.id = a.user_id left join public.bolt_dfy d on d.user_id = a.user_id
    where a.plan = 'dfy' and not a.is_owner order by a.created_at desc`;
  const out = [];
  for (const r of rows) {
    const brands = [];
    for (const b of await brandsOf(r.user_id)) {
      const st = (await db`select
          count(*) filter (where data->>'date' between ${today} and ${in30})::int as next30,
          count(*) filter (where data->>'date' >= ${today} and data->>'status' = 'draft')::int as drafts,
          count(*) filter (where data->>'date' >= ${today} and data->>'status' in ('approved','scheduled'))::int as ready,
          count(*) filter (where data->>'date' >= ${today} and data->>'clientStatus' = 'changes')::int as changes
        from public.bolt_docs where user_id = ${r.user_id} and col = 'posts' and data->>'brandId' = ${b.id}`)[0];
      const plan = (await db`select info, done_at, link_sent_at from public.bolt_dfy_runs where user_id = ${r.user_id} and brand_id = ${b.id} and kind = 'plan' and month = ${nm}`)[0] || null;
      const rep = (await db`select done_at from public.bolt_dfy_runs where user_id = ${r.user_id} and brand_id = ${b.id} and kind = 'report' and month = ${pm}`)[0] || null;
      const share = (await db`select last_seen from public.bolt_shares where user_id = ${r.user_id} and brand_id = ${b.id} and not revoked order by created_at desc limit 1`)[0] || null;
      const chans = Object.values(b.channels || {}).filter((v: any) => v && v !== "none").length;
      brands.push({ id: b.id, name: b.name, ...st, channels: chans, plan, reportSent: rep?.done_at || null, clientLastSeen: share?.last_seen || null });
    }
    const todo: string[] = [];
    if (!live(r)) todo.push("Their plan isn't active.");
    if (!r.submitted_at) todo.push("Waiting for their intake form.");
    else if (!brands.length) todo.push("Add their brand: work in their account, then paste their website.");
    if (r.submitted_at && !r.buffer) todo.push("Connect Buffer in their Settings.");
    for (const b of brands) {
      if (!b.channels) todo.push(`${b.name}: pick social accounts in Brands.`);
      if (b.changes) todo.push(`${b.name}: ${b.changes} change request${b.changes > 1 ? "s" : ""} from the client.`);
      if (b.plan?.done_at && !b.plan.link_sent_at) todo.push(`${b.name}: next month is planned. Check it, then send the approval link.`);
    }
    out.push({ uid: r.user_id, email: r.email, status: r.status, intake: r.intake || {}, submitted: r.submitted_at, notes: r.notes, buffer: !!r.buffer, brands, todo, nextMonth: nm });
  }
  return out;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const cronKey = req.headers.get("x-alerts-key");
    if (cronKey) {
      const k = await db`select value from public.bolt_config where key = 'alerts_key'`;
      if (!k[0]?.value || k[0].value !== cronKey) return err("forbidden", 403);
      return json(await cron());
    }
    const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    const { data: u, error } = await auth.auth.getUser(token);
    if (error || !u?.user) return err("Please sign in again.", 401);
    const uid = u.user.id;
    const body = await req.json().catch(() => ({}));
    const a = (await db`select * from public.bolt_accounts where user_id = ${uid}`)[0] || {};
    const action = String(body.action || "");

    // ----- client: intake form -----
    if (action === "intake_get") {
      const r = (await db`select intake, submitted_at from public.bolt_dfy where user_id = ${uid}`)[0];
      return json({ result: { dfy: a.plan === "dfy", intake: r?.intake || {}, submitted: r?.submitted_at || null } });
    }
    if (action === "intake_submit") {
      if (a.plan !== "dfy" && !a.is_owner) return err("This form is for Done-For-You clients.", 403);
      const f = body.intake || {}, s = (k: string, n = 600) => String(f[k] || "").trim().slice(0, n);
      const intake = { business: s("business", 120), website: s("website", 200), city: s("city", 120), contact: EMAIL_RE.test(s("contact", 200)) ? s("contact", 200) : "", phone: s("phone", 40),
        goals: s("goals", 1200), customers: s("customers", 800), promos: s("promos", 1200), avoid: s("avoid", 800), socials: s("socials", 800),
        platforms: (Array.isArray(f.platforms) ? f.platforms : []).filter((p: string) => PLATFORMS.includes(p)), perWeek: [3, 5, 7].includes(Number(f.perWeek)) ? Number(f.perWeek) : 3 };
      if (!intake.business || !intake.website) return err("Add your business name and website.");
      const first = !(await db`select submitted_at from public.bolt_dfy where user_id = ${uid} and submitted_at is not null`).length;
      await db`insert into public.bolt_dfy(user_id, intake, submitted_at, updated_at) values (${uid}, ${db.json(intake)}, now(), now())
               on conflict (user_id) do update set intake = excluded.intake, submitted_at = coalesce(public.bolt_dfy.submitted_at, now()), updated_at = now()`;
      try {
        for (const to of await ownerEmails()) {
          const subj = `${first ? "New" : "Updated"} Done-For-You form: ${intake.business}`;
          await send(to, subj, shell(subj, P(`<b>${hx(intake.business)}</b> (${hx(intake.website)}) ${first ? "filled in" : "updated"} their form.`) + P(`Goals: ${hx(intake.goals || "not given")}`) + P("Open Clients in Bolt to set them up."), "Open Clients", APP + "#clients"), `${intake.business} ${first ? "filled in" : "updated"} their Done-For-You form. Open Clients in Bolt: ${APP}#clients`);
        }
      } catch (e) { console.error(e); }
      return json({ result: { ok: true } });
    }

    // ----- owner only below -----
    if (!a.is_owner) return err("Only the Bolt owner can do that.", 403);
    if (action === "clients") return json({ result: { clients: await clientsList() } });
    const target = String(body.uid || "");
    if (!/^[0-9a-f-]{36}$/i.test(target)) return err("Pick a client.");
    const t = (await db`select a.*, coalesce(a.email, u.email) as mail from public.bolt_accounts a join auth.users u on u.id = a.user_id where a.user_id = ${target}`)[0];
    if (!t || t.plan !== "dfy" || t.is_owner) return err("That account isn't a Done-For-You client.", 403);
    if (action === "act_as") {
      const { data, error: e2 } = await admin.auth.admin.generateLink({ type: "magiclink", email: t.mail });
      if (e2 || !data?.properties?.hashed_token) return err("Couldn't open their account: " + (e2?.message || "no link"), 500);
      await db`insert into public.bolt_alerts_sent(user_id, kind, ref) values (${uid}, 'act_as', ${target + ":" + Date.now()})`;
      return json({ result: { token_hash: data.properties.hashed_token, email: t.mail } });
    }
    if (action === "send_link") {
      const b = (await brandsOf(target)).find((x: any) => x.id === String(body.brandId || ""));
      if (!b) return err("Pick a brand.");
      return json({ result: await sendLink(target, b, nextMonth()) });
    }
    if (action === "plan_now") {
      const b = (await brandsOf(target)).find((x: any) => x.id === String(body.brandId || ""));
      if (!b) return err("Pick a brand.");
      const intake = (await db`select intake from public.bolt_dfy where user_id = ${target}`)[0]?.intake || {};
      const fin = await planStep(target, b, intake, nextMonth());
      const run = (await db`select info from public.bolt_dfy_runs where user_id = ${target} and brand_id = ${b.id} and kind = 'plan' and month = ${monthKey(nextMonth())}`)[0];
      return json({ result: { done: fin, info: { done: run?.info?.done, total: run?.info?.total } } });
    }
    if (action === "send_report") {
      const b = (await brandsOf(target)).find((x: any) => x.id === String(body.brandId || ""));
      if (!b) return err("Pick a brand.");
      return json({ result: await sendReport(target, b, prevMonth()) });
    }
    if (action === "save_notes") {
      await db`insert into public.bolt_dfy(user_id, notes) values (${target}, ${String(body.notes || "").slice(0, 4000)}) on conflict (user_id) do update set notes = excluded.notes, updated_at = now()`;
      return json({ result: { ok: true } });
    }
    return err("Unknown action.");
  } catch (e: any) {
    console.error(e);
    return err(e?.message || "Something went wrong.", 500);
  }
});
