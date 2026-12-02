// Fetches a public image and returns it as base64 JSON, for reader.fetch_image().
// Set the IMG64_KEY secret in Supabase (Edge Functions → Secrets) and use the same value in the SQL function.
import { encodeBase64 } from "jsr:@std/encoding@1/base64";

const KEY = Deno.env.get("IMG64_KEY") ?? "";
const MAX = 2_500_000;

function json(o: unknown, status = 200) {
  return new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json" } });
}

function blockedHost(h: string) {
  h = h.toLowerCase();
  return !h.includes(".") || /^[0-9.]+$/.test(h) || h.includes(":") || h.startsWith("[") ||
    h === "localhost" || h.endsWith(".local") || h.endsWith(".internal") || h.endsWith(".localhost") ||
    h.endsWith("supabase.co") || h.endsWith("supabase.com");
}

Deno.serve(async (req) => {
  const u = new URL(req.url);
  if (!KEY || u.searchParams.get("k") !== KEY) return json({ ok: false, error: "forbidden" }, 403);
  let target: URL;
  try { target = new URL(u.searchParams.get("url") || ""); } catch { return json({ ok: false, error: "bad url" }, 400); }
  if (!/^https?:$/.test(target.protocol) || blockedHost(target.hostname)) return json({ ok: false, error: "not allowed" }, 400);
  try {
    const r = await fetch(target, { redirect: "follow", signal: AbortSignal.timeout(15000), headers: { "User-Agent": "Mozilla/5.0 (compatible; SEOStudioBot/1.0)", "Accept": "image/*" } });
    if (blockedHost(new URL(r.url).hostname)) return json({ ok: false, error: "not allowed" }, 400);
    const type = (r.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    if (!r.ok) return json({ ok: false, error: "status " + r.status });
    if (!type.startsWith("image/")) return json({ ok: false, error: "not an image: " + type });
    const len = Number(r.headers.get("content-length") || 0);
    if (len > MAX) return json({ ok: false, error: "too large" });
    const buf = new Uint8Array(await r.arrayBuffer());
    if (buf.length > MAX) return json({ ok: false, error: "too large" });
    return json({ ok: true, type, bytes: buf.length, b64: encodeBase64(buf) });
  } catch (e) {
    return json({ ok: false, error: String((e as Error).message || e) });
  }
});
