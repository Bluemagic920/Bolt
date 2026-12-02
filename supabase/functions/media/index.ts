// Serves post images saved by reader.save_media() at /functions/v1/media/<id>.jpg so Buffer can download them.
import postgres from "npm:postgres@3.4.5";
import { decodeBase64 } from "jsr:@std/encoding@1/base64";

const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { max: 2, prepare: false });

Deno.serve(async (req) => {
  const m = new URL(req.url).pathname.match(/([a-z0-9]{16,40})\.jpg$/);
  if (!m) return new Response("not found", { status: 404 });
  try {
    const rows = await sql`select mime, b64 from public.media where id = ${m[1]}`;
    if (!rows.length) return new Response("not found", { status: 404 });
    const bytes = decodeBase64(rows[0].b64);
    return new Response(bytes, { headers: { "Content-Type": rows[0].mime || "image/jpeg", "Content-Length": String(bytes.length), "Cache-Control": "public, max-age=31536000, immutable" } });
  } catch {
    return new Response("error", { status: 500 });
  }
});
