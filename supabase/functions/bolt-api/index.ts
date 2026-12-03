// Bolt API: one server endpoint for the website version of Bolt.
// Checks the signed-in user, their plan and usage, then does the work
// (Claude writing, website reading, image generation, Buffer posting).
import postgres from "npm:postgres@3.4.5";
import { createClient } from "npm:@supabase/supabase-js@2";

const db = postgres(Deno.env.get("SUPABASE_DB_URL")!, { max: 3, prepare: false });
const auth = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!);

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
  const prompt = `${style || "Read this like an upbeat, friendly social media ad voiceover, brisk and clear, finishing in about 10 seconds"}:\n${text}`;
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
    // Hourly timer: publish scheduled blog articles (called by pg_cron with the shared key)
    const cronKey = req.headers.get("x-alerts-key");
    if (cronKey) {
      const k = await db`select value from public.bolt_config where key = 'alerts_key'`;
      if (!k[0]?.value || k[0].value !== cronKey) return json({ error: { code: "forbidden", message: "forbidden" } }, 403);
      const cb = await req.clone().json().catch(() => ({}));
      if (cb.rebuild) { await blogSync([]); return json({ rebuilt: true }); }
      return json({ published: await blogPublishDue() });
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
      return json({ email: u.user.email, owner: a.is_owner, billing: !!a.stripe_customer, plan: a.is_owner ? "owner" : a.plan, status: a.status, trial_ends: a.trial_ends, active: active(a), usage: { ai: a.ai_posts, images: a.ai_images, limits: a.is_owner ? null : LIMITS[a.plan] || null }, buffer: hasBuffer, alerts: a.alerts !== false });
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
