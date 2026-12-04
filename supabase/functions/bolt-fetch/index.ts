// Backup page reader for Bolt's website tools. The database reader (curl) can't talk to a few
// websites whose HTTP/2 setup it trips over; this fetches the same page another way:
// first Deno's fetch, then a plain HTTP/1.1 request over its own TLS connection.
// Only the database can call it (shared key), and the database has already checked the address.
// Called from reader.fetch_page (migration 003) when curl fails.
import postgres from "npm:postgres@3.4.5";
const db = postgres(Deno.env.get("SUPABASE_DB_URL")!, { max: 1, prepare: false });

function allowed(u: URL) {
  const h = u.hostname.toLowerCase();
  if (!/^https?:$/.test(u.protocol)) return false;
  if (!h.includes(".") || /^[\d.]+$/.test(h) || h.includes(":") || h.startsWith("[")) return false;
  if (/(^|\.)(localhost|local|internal)$/.test(h) || /supabase\.(co|com)$/.test(h) || h === "metadata.google.internal") return false;
  return true;
}
const BOT = "Mozilla/5.0 (compatible; SEOStudioBot/1.0)";
const BROWSER = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

async function viaFetch(u: URL, ua: string) {
  let cur = u;
  for (let i = 0; i < 5; i++) {
    const r = await fetch(cur, { redirect: "manual", signal: AbortSignal.timeout(15000), headers: { "User-Agent": ua, Accept: "text/html,*/*;q=0.8" } });
    const loc = r.headers.get("location");
    if (r.status >= 300 && r.status < 400 && loc) { cur = new URL(loc, cur); if (!allowed(cur)) throw new Error("That address is not allowed"); await r.body?.cancel(); continue; }
    return { status: r.status, ctype: r.headers.get("content-type"), text: (await r.text()).slice(0, 600000) };
  }
  throw new Error("Too many redirects");
}

// One HTTP/1.1 GET over a raw TLS (or TCP) connection, read until the server closes it.
async function raw(u: URL, ua: string) {
  const port = Number(u.port) || (u.protocol === "https:" ? 443 : 80);
  const conn: any = u.protocol === "https:"
    ? await Deno.connectTls({ hostname: u.hostname, port, alpnProtocols: ["http/1.1"] })
    : await Deno.connect({ hostname: u.hostname, port });
  const timer = setTimeout(() => { try { conn.close(); } catch { /* closed */ } }, 15000);
  try {
    const req = `GET ${u.pathname || "/"}${u.search} HTTP/1.1\r\nHost: ${u.host}\r\nUser-Agent: ${ua}\r\nAccept: text/html,*/*;q=0.8\r\nAccept-Language: en-US,en;q=0.9\r\nAccept-Encoding: identity\r\nConnection: close\r\n\r\n`;
    await conn.write(new TextEncoder().encode(req));
    const parts: Uint8Array[] = []; let n = 0; const buf = new Uint8Array(32768);
    while (n < 900000) { let k: number | null = null; try { k = await conn.read(buf); } catch { break; } if (k === null) break; parts.push(buf.slice(0, k)); n += k; }
    const all = new Uint8Array(n); let o = 0; for (const p of parts) { all.set(p, o); o += p.length; }
    let sep = -1; for (let i = 0; i < all.length - 3; i++) if (all[i] === 13 && all[i + 1] === 10 && all[i + 2] === 13 && all[i + 3] === 10) { sep = i; break; }
    if (sep < 0) throw new Error("No reply from the website");
    const head = new TextDecoder().decode(all.slice(0, sep)).split("\r\n");
    const status = Number((head[0].match(/^HTTP\/1\.[01] (\d{3})/) || [])[1] || 0);
    const hd: Record<string, string> = {}; for (const l of head.slice(1)) { const c = l.indexOf(":"); if (c > 0) hd[l.slice(0, c).trim().toLowerCase()] = l.slice(c + 1).trim(); }
    let body = all.slice(sep + 4);
    if (/chunked/i.test(hd["transfer-encoding"] || "")) {
      const out: Uint8Array[] = []; let i = 0;
      while (i < body.length) {
        let e = i; while (e < body.length - 1 && !(body[e] === 13 && body[e + 1] === 10)) e++;
        const size = parseInt(new TextDecoder().decode(body.slice(i, e)).split(";")[0], 16);
        if (!size) break;
        out.push(body.slice(e + 2, e + 2 + size)); i = e + 2 + size + 2;
      }
      const t = out.reduce((s, x) => s + x.length, 0); const b = new Uint8Array(t); let p = 0; for (const x of out) { b.set(x, p); p += x.length; } body = b;
    }
    return { status, ctype: hd["content-type"] || null, loc: hd["location"], text: new TextDecoder().decode(body).slice(0, 600000) };
  } finally { clearTimeout(timer); try { conn.close(); } catch { /* closed */ } }
}
async function viaRaw(u: URL, ua: string) {
  let cur = u;
  for (let i = 0; i < 5; i++) {
    const r = await raw(cur, ua);
    if (r.status >= 300 && r.status < 400 && r.loc) { cur = new URL(r.loc, cur); if (!allowed(cur)) throw new Error("That address is not allowed"); continue; }
    return r;
  }
  throw new Error("Too many redirects");
}

Deno.serve(async (req) => {
  const k = await db`select value from public.bolt_config where key = 'alerts_key'`;
  if (!k[0]?.value || req.headers.get("x-alerts-key") !== k[0].value) return new Response("forbidden", { status: 403 });
  const { url } = await req.json().catch(() => ({}));
  let u: URL;
  try { u = new URL(String(url || "")); } catch { return Response.json({ ok: false, error: "bad url" }); }
  if (!allowed(u)) return Response.json({ ok: false, error: "That address is not allowed" });
  const tries: [string, (u: URL, ua: string) => Promise<any>, string][] = [[BOT, viaFetch, "deno"], [BROWSER, viaRaw, "http1"], [BOT, viaRaw, "http1-bot"]];
  const errs: string[] = [];
  for (const [ua, fn, via] of tries) {
    try {
      const r = await fn(u, ua);
      if (r.status >= 400 && via !== "http1-bot") { errs.push(`${via}: HTTP ${r.status}`); continue; }
      return Response.json({ ok: r.status >= 200 && r.status < 400, status: r.status, content_type: r.ctype, bytes: r.text.length, html: r.text, via });
    } catch (e) { errs.push(`${via}: ${String((e as Error)?.message || e).slice(0, 200)}`); }
  }
  return Response.json({ ok: false, error: errs.join(" | ") });
});
