// Bolt client review: a private link an agency sends to its client.
// Public actions (with the link's token): list upcoming posts, approve one, ask for changes.
// Signed-in actions (agency): get, create or turn off the link for a brand.
import postgres from "npm:postgres@3.4.5";
import { createClient } from "npm:@supabase/supabase-js@2";

const db = postgres(Deno.env.get("SUPABASE_DB_URL")!, { max: 2, prepare: false });
const auth = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!);
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const err = (message: string, status = 400) => json({ error: { message } }, status);
const REVIEW_URL = "https://bolt.profitharborai.com/review/?t=";

function newToken() {
  const b = new Uint8Array(18); crypto.getRandomValues(b);
  return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function phoenixToday() { return new Date(Date.now() - 7 * 3600 * 1000).toISOString().slice(0, 10); }

async function brandDoc(uid: string, brandId: string) {
  const r = await db`select data from public.bolt_docs where user_id = ${uid} and col = 'brands' and id = ${brandId}`;
  return r[0]?.data || null;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    // one-click unsubscribe from a Bolt email series (RFC 8058 POST, or the unsubscribe page)
    const qUnsub = new URL(req.url).searchParams.get("unsub");
    const body = qUnsub ? {} : await req.json().catch(() => ({}));
    const action = qUnsub ? "unsub" : String(body.action || "");
    if (action === "unsub") {
      const c = String(qUnsub || body.c || "");
      if (!/^[0-9a-f-]{36}$/i.test(c)) return err("This unsubscribe link isn't complete.", 404);
      const r = await db`update public.bolt_contacts set unsubscribed_at = coalesce(unsubscribed_at, now()) where id = ${c}::uuid returning (select data->>'name' from public.bolt_docs d where d.user_id = bolt_contacts.user_id and d.col = 'brands' and d.id = bolt_contacts.brand_id) as brand`;
      return json({ ok: true, brand: r[0]?.brand || "" });
    }

    // ----- agency (signed in) -----
    if (action.startsWith("share_")) {
      const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
      const { data: u, error } = await auth.auth.getUser(token);
      if (error || !u?.user) return err("Please sign in again.", 401);
      const uid = u.user.id, brandId = String(body.brandId || "").slice(0, 80);
      if (!brandId || !(await brandDoc(uid, brandId))) return err("Pick a brand first.");
      if (action === "share_get") {
        const r = await db`select token, created_at, last_seen from public.bolt_shares where user_id = ${uid} and brand_id = ${brandId} and not revoked order by created_at desc limit 1`;
        return json({ result: r[0] ? { url: REVIEW_URL + r[0].token, created: r[0].created_at, lastSeen: r[0].last_seen } : null });
      }
      if (action === "share_create") {
        await db`update public.bolt_shares set revoked = true where user_id = ${uid} and brand_id = ${brandId}`;
        const t = newToken();
        await db`insert into public.bolt_shares(token, user_id, brand_id) values (${t}, ${uid}, ${brandId})`;
        return json({ result: { url: REVIEW_URL + t, created: new Date().toISOString(), lastSeen: null } });
      }
      if (action === "share_revoke") {
        await db`update public.bolt_shares set revoked = true where user_id = ${uid} and brand_id = ${brandId}`;
        return json({ ok: true });
      }
      return err("Unknown action.");
    }

    // ----- client (link token) -----
    const t = String(body.token || "").slice(0, 64);
    if (!t) return err("This link isn't complete. Ask for a new one.", 404);
    const s = (await db`select * from public.bolt_shares where token = ${t} and not revoked`)[0];
    if (!s) return err("This review link has expired. Ask for a new one.", 404);
    const b = await brandDoc(s.user_id, s.brand_id);
    if (!b) return err("This brand no longer exists.", 404);

    if (action === "list") {
      await db`update public.bolt_shares set last_seen = now() where token = ${t}`;
      const today = phoenixToday();
      const rows = await db`select id, data from public.bolt_docs where user_id = ${s.user_id} and col = 'posts'
        and data->>'brandId' = ${s.brand_id} and data->>'status' in ('draft','approved','scheduled') and coalesce(data->>'date','9999') >= ${today}
        order by data->>'date', data->>'time' limit 60`;
      const posts = rows.map((r: any) => {
        const p = r.data || {};
        return { id: r.id, date: p.date, time: p.time, platform: p.platform, caption: p.caption || "", hashtags: p.hashtags || [],
          status: p.status, image: p.previewUrl || p.mediaUrl || "", video: p.videoUrl || "", client: p.clientStatus || "", note: p.clientNote || "" };
      });
      const logo = typeof b.logo === "string" && b.logo.length < 300000 ? b.logo : "";
      const agr = (await db`select g.name, g.logo_url, g.logo_b64, g.logo_mime, g.color, g.website from public.bolt_agency g join public.bolt_accounts a on a.user_id = g.user_id
        where g.user_id = ${s.user_id} and (a.is_owner or a.plan in ('agency', 'dfy')) and g.name <> ''`)[0] || null;
      const lm = /\/media\/([a-z0-9]{16,40})\.jpg$/.exec(agr?.logo_url || "");
      if (lm && agr.logo_b64) { try { await db`insert into public.media(id, b64, mime) values (${lm[1]}, ${agr.logo_b64}, ${agr.logo_mime || "image/png"}) on conflict (id) do update set created_at = now()`; } catch (e) { console.error(e); } }
      const ag = agr ? { name: agr.name, logo_url: agr.logo_url, color: agr.color, website: agr.website } : null;
      return json({ result: { brand: { name: b.name || "Your brand", colors: b.colors || {}, logo }, agency: ag, posts } });
    }

    if (action === "approve" || action === "change") {
      const id = String(body.id || "").slice(0, 80);
      const row = (await db`select data from public.bolt_docs where user_id = ${s.user_id} and col = 'posts' and id = ${id}`)[0];
      if (!row || row.data?.brandId !== s.brand_id) return err("That post isn't on this page anymore.", 404);
      const p = row.data;
      if (action === "approve") {
        const patch: Record<string, unknown> = { clientStatus: "approved", clientNote: "", clientAt: Date.now() };
        if (p.status === "draft") patch.status = "approved";
        await db`update public.bolt_docs set data = data || ${db.json(patch)}, updated_at = now() where user_id = ${s.user_id} and col = 'posts' and id = ${id}`;
        return json({ ok: true, status: patch.status || p.status });
      }
      const note = String(body.note || "").trim().slice(0, 1000);
      if (!note) return err("Tell us what to change.");
      const patch: Record<string, unknown> = { clientStatus: "changes", clientNote: note, clientAt: Date.now() };
      if (p.status === "approved") patch.status = "draft";
      await db`update public.bolt_docs set data = data || ${db.json(patch)}, updated_at = now() where user_id = ${s.user_id} and col = 'posts' and id = ${id}`;
      return json({ ok: true, status: patch.status || p.status });
    }
    return err("Unknown action.");
  } catch (e: any) {
    console.error(e);
    return err("Something went wrong. Try again in a minute.", 500);
  }
});
