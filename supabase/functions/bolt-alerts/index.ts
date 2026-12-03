// Bolt alerts: runs once a day (pg_cron) and emails customers through Resend.
//  - "Your free trial ends in 2 days"
//  - "N posts are waiting for your OK" (drafts due in the next 2 days)
// Each alert is sent once (bolt_alerts_sent). Customers can turn alerts off in Settings.
import postgres from "npm:postgres@3.4.5";

const db = postgres(Deno.env.get("SUPABASE_DB_URL")!, { max: 2, prepare: false });
const APP = "https://bolt.profitharborai.com/app/";
const FROM = Deno.env.get("RESEND_FROM") || "Bolt <alerts@mail.profitharborai.com>";
const REPLY_TO = "support@profitharborai.com";

const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

function shell(title: string, bodyHtml: string, button: string, url: string) {
  return `<!doctype html><html><body style="margin:0;background:#EAF2FF;font-family:Nunito,Segoe UI,Arial,sans-serif;color:#1B2A6B">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#EAF2FF;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:24px;overflow:hidden">
<tr><td style="background:#2F5BFF;padding:16px 24px;color:#ffffff;font-size:22px;font-weight:700">&#9889; Bolt</td></tr>
<tr><td style="padding:26px 24px 8px"><h1 style="margin:0 0 12px;font-size:24px;line-height:1.2">${esc(title)}</h1>${bodyHtml}</td></tr>
<tr><td style="padding:8px 24px 28px"><a href="${url}" style="display:inline-block;background:#FFD21F;color:#1B2A6B;text-decoration:none;font-weight:700;padding:13px 26px;border-radius:999px;border-bottom:4px solid #E0A800">${esc(button)}</a></td></tr>
</table>
<p style="font-size:12px;color:#5468A8;max-width:520px;margin:14px auto 0">You're getting this because you have a Bolt account. Turn these emails off any time in Bolt → Settings. Questions? Reply to this email or write to ${REPLY_TO}.</p>
</td></tr></table></body></html>`;
}

async function send(to: string, subject: string, html: string, text: string) {
  const key = Deno.env.get("RESEND_API_KEY");
  if (!key) throw new Error("RESEND_API_KEY missing");
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: FROM, to: [to], reply_to: REPLY_TO, subject, html, text, headers: { "List-Unsubscribe": `<mailto:${REPLY_TO}?subject=Unsubscribe%20from%20Bolt%20alerts>` } }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j?.message || `Resend ${r.status}`);
  return j.id;
}

// Mark first so a crash can't cause a double send; undo if sending fails.
async function once(uid: string, kind: string, ref: string, fn: () => Promise<unknown>) {
  const got = await db`insert into public.bolt_alerts_sent(user_id, kind, ref) values (${uid}, ${kind}, ${ref}) on conflict do nothing returning 1`;
  if (!got.length) return false;
  try { await fn(); return true; }
  catch (e) { await db`delete from public.bolt_alerts_sent where user_id = ${uid} and kind = ${kind} and ref = ${ref}`; throw e; }
}

function phoenixDate(d: Date) { // Bolt's calendar dates are local; Arizona has no DST
  const p = new Date(d.getTime() - 7 * 3600 * 1000);
  return p.toISOString().slice(0, 10);
}

Deno.serve(async (req) => {
  const k = await db`select value from public.bolt_config where key = 'alerts_key'`;
  const want = k[0]?.value;
  if (!want || req.headers.get("x-alerts-key") !== want) return new Response("forbidden", { status: 403 });
  const url = new URL(req.url);
  const dry = url.searchParams.get("dry") === "1";
  const onlyTo = url.searchParams.get("to"); // test: send a sample of each email to this address
  const out: any = { trial: [], approval: [], errors: [] };

  if (onlyTo) {
    const ends = new Date(Date.now() + 2 * 86400000).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });
    await send(onlyTo, "Your Bolt free trial ends in 2 days",
      shell("Your free trial ends " + ends, `<p style="margin:0 0 12px;font-size:16px;line-height:1.55">Your plan starts automatically after the trial, so your posts keep going out on schedule. Nothing to do if you're staying.</p><p style="margin:0;font-size:16px;line-height:1.55">Want to change plans or cancel? You can do it in a minute from Billing in Bolt.</p>`, "Open Bolt", APP),
      `Your Bolt free trial ends ${ends}. Your plan starts automatically after the trial. To change plans or cancel, open Billing in Bolt: ${APP}`);
    await send(onlyTo, "3 posts are waiting for your OK",
      shell("3 posts are waiting for your OK", `<p style="margin:0 0 12px;font-size:16px;line-height:1.55">These go out soon, but only after you approve them:</p><ul style="margin:0 0 4px;padding-left:20px;font-size:15px;line-height:1.6"><li><b>Zeus One</b> · Facebook · Fri, Dec 4</li><li><b>Zeus One</b> · Instagram · Sat, Dec 5</li><li><b>Zeus One</b> · TikTok · Sat, Dec 5</li></ul>`, "Review my posts", APP + "#calendar"),
      `3 posts are waiting for your OK. Review them: ${APP}#calendar`);
    return Response.json({ ok: true, test: onlyTo });
  }

  // 1) Trials ending in about 2 days
  const trials = await db`
    select a.user_id, coalesce(a.email, u.email) as email, a.trial_ends
    from public.bolt_accounts a join auth.users u on u.id = a.user_id
    where a.status = 'trialing' and not a.is_owner and a.alerts
      and a.trial_ends > now() + interval '36 hours' and a.trial_ends <= now() + interval '60 hours'`;
  for (const t of trials) {
    if (!t.email) continue;
    const ends = new Date(t.trial_ends).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "America/Phoenix" });
    out.trial.push(t.email);
    if (dry) continue;
    try {
      await once(t.user_id, "trial_ending", new Date(t.trial_ends).toISOString().slice(0, 10), () => send(t.email, "Your Bolt free trial ends in 2 days",
        shell("Your free trial ends " + ends, `<p style="margin:0 0 12px;font-size:16px;line-height:1.55">Your plan starts automatically after the trial, so your posts keep going out on schedule. Nothing to do if you're staying.</p><p style="margin:0;font-size:16px;line-height:1.55">Want to change plans or cancel? You can do it in a minute from Billing in Bolt.</p>`, "Open Bolt", APP),
        `Your Bolt free trial ends ${ends}. Your plan starts automatically after the trial. To change plans or cancel, open Billing in Bolt: ${APP}`));
    } catch (e) { out.errors.push(String((e as Error).message)); }
  }

  // 2) Draft posts due today, tomorrow or the day after
  const today = phoenixDate(new Date());
  const until = phoenixDate(new Date(Date.now() + 2 * 86400000));
  const drafts = await db`
    select d.user_id, coalesce(a.email, u.email) as email, d.data->>'date' as date, d.data->>'platform' as platform,
           coalesce(b.data->>'name', 'Your brand') as brand
    from public.bolt_docs d
    join public.bolt_accounts a on a.user_id = d.user_id
    join auth.users u on u.id = d.user_id
    left join public.bolt_docs b on b.user_id = d.user_id and b.col = 'brands' and b.id = d.data->>'brandId'
    where d.col = 'posts' and d.data->>'status' = 'draft' and a.alerts
      and (a.is_owner or a.status = 'active' or (a.status = 'trialing' and (a.trial_ends is null or a.trial_ends > now())))
      and d.data->>'date' between ${today} and ${until}
    order by d.user_id, d.data->>'date'`;
  const byUser = new Map<string, any[]>();
  for (const r of drafts) { if (!byUser.has(r.user_id)) byUser.set(r.user_id, []); byUser.get(r.user_id)!.push(r); }
  for (const [uid, rows] of byUser) {
    const email = rows[0].email;
    if (!email) continue;
    const n = rows.length;
    const subject = `${n} post${n === 1 ? " is" : "s are"} waiting for your OK`;
    const fmt = (d: string) => new Date(d + "T12:00:00Z").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
    const list = rows.slice(0, 8).map((r) => `<li><b>${esc(r.brand)}</b> · ${esc(r.platform || "Post")} · ${fmt(r.date)}</li>`).join("") + (n > 8 ? `<li>and ${n - 8} more</li>` : "");
    out.approval.push({ email, n });
    if (dry) continue;
    try {
      await once(uid, "approval", today, () => send(email, subject,
        shell(subject, `<p style="margin:0 0 12px;font-size:16px;line-height:1.55">These go out soon, but only after you approve them:</p><ul style="margin:0 0 4px;padding-left:20px;font-size:15px;line-height:1.6">${list}</ul>`, "Review my posts", APP + "#calendar"),
        `${subject}. Review them: ${APP}#calendar`));
    } catch (e) { out.errors.push(String((e as Error).message)); }
  }

  // 3) Find clients follow-ups that are due, and client change requests
  const fus = await db`
    select d.user_id, coalesce(a.email, u.email) as email, d.id, coalesce(nullif(d.data->>'business',''), d.data->>'url') as biz, coalesce((d.data->>'fu')::int, 0) as fu
    from public.bolt_docs d
    join public.bolt_accounts a on a.user_id = d.user_id
    join auth.users u on u.id = d.user_id
    where d.col = 'leads' and d.data->>'status' = 'Contacted' and a.alerts and coalesce((d.data->>'fu')::int, 0) < 2
      and (a.is_owner or a.status = 'active' or (a.status = 'trialing' and (a.trial_ends is null or a.trial_ends > now())))
      and (case when coalesce((d.data->>'fu')::int, 0) = 0 then (d.data->>'contactedAt')::bigint + 3*86400000
                else coalesce((d.data->>'lastFuAt')::bigint, (d.data->>'contactedAt')::bigint) + 5*86400000 end) <= extract(epoch from now()) * 1000
      and d.data ? 'contactedAt'`;
  const ch = await db`
    select d.user_id, coalesce(a.email, u.email) as email, d.id, coalesce(b.data->>'name', 'Your brand') as brand, d.data->>'clientNote' as note, d.data->>'date' as date
    from public.bolt_docs d
    join public.bolt_accounts a on a.user_id = d.user_id
    join auth.users u on u.id = d.user_id
    left join public.bolt_docs b on b.user_id = d.user_id and b.col = 'brands' and b.id = d.data->>'brandId'
    where d.col = 'posts' and d.data->>'clientStatus' = 'changes' and a.alerts and d.data->>'date' >= ${today}`;
  out.followups = []; out.changes = [];
  const group = (rows: any[]) => { const m = new Map<string, any[]>(); for (const r of rows) { if (!m.has(r.user_id)) m.set(r.user_id, []); m.get(r.user_id)!.push(r); } return m; };
  for (const [uid, rows] of group(fus)) {
    const email = rows[0].email; if (!email) continue;
    const n = rows.length, subject = `${n} follow-up email${n === 1 ? " is" : "s are"} due`;
    const list = rows.slice(0, 8).map((r) => `<li><b>${esc(r.biz)}</b> · ${r.fu ? "last note" : "first nudge"}</li>`).join("") + (n > 8 ? `<li>and ${n - 8} more</li>` : "");
    out.followups.push({ email, n }); if (dry) continue;
    try {
      await once(uid, "followup", rows.map((r) => r.id + ":" + r.fu).sort().join(",").slice(0, 400), () => send(email, subject,
        shell(subject, `<p style="margin:0 0 12px;font-size:16px;line-height:1.55">You emailed these businesses a few days ago. A short, friendly nudge now often gets the reply:</p><ul style="margin:0 0 4px;padding-left:20px;font-size:15px;line-height:1.6">${list}</ul>`, "Open Find clients", APP + "#leads"),
        `${subject}. Open Find clients: ${APP}#leads`));
    } catch (e) { out.errors.push(String((e as Error).message)); }
  }
  for (const [uid, rows] of group(ch)) {
    const email = rows[0].email; if (!email) continue;
    const n = rows.length, subject = `Your client asked for changes on ${n} post${n === 1 ? "" : "s"}`;
    const list = rows.slice(0, 8).map((r) => `<li><b>${esc(r.brand)}</b>: “${esc(String(r.note || "").slice(0, 140))}”</li>`).join("");
    out.changes.push({ email, n }); if (dry) continue;
    try {
      await once(uid, "client_changes", rows.map((r) => r.id + ":" + String(r.note || "").length).sort().join(",").slice(0, 400), () => send(email, subject,
        shell(subject, `<ul style="margin:0 0 4px;padding-left:20px;font-size:15px;line-height:1.6">${list}</ul><p style="margin:12px 0 0;font-size:15px">Make the change in Calendar, then tap Approve.</p>`, "Open Calendar", APP + "#calendar"),
        `${subject}. Open Calendar: ${APP}#calendar`));
    } catch (e) { out.errors.push(String((e as Error).message)); }
  }

  return Response.json(out);
});
