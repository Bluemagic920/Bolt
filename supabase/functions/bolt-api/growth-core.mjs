// Pure, dependency-free growth logic, shared by Deno and Node tests.
export const PRICE = Object.freeze({ search: 5, draft: 20, visibility: 20 });
export const LIMIT = Object.freeze({ search: 3000, draft: 4000, visibility: 3000, total: 10000 });
export const MODEL = "claude-haiku-5-5";
export const clean = (value, max = 200) => String(value ?? "").replace(/[\x00-\x1f\x7f]/g, " ").trim().slice(0, max);
export const normal = s => clean(s, 10000).normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
export function publicHttps(value) {
  try {
    const u = new URL(String(value));
    if (u.protocol !== "https:" || u.username || u.password || u.port || u.href.length > 2000) return null;
    const h = u.hostname.toLowerCase();
    if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(h)) return null;
    if (/(?:^|\.)(?:local|localhost|internal|test|invalid|example|onion|home|lan|arpa)$/.test(h)) return null;
    if (/(?:^|\.)(?:supabase\.(?:co|com)|localhost\.localdomain|nip\.io|sslip\.io|localtest\.me)$/.test(h)) return null;
    u.hash = "";
    // Preserve semantic query parameters, strip tracking parameters and fragments.
    for (const k of [...u.searchParams.keys()]) if (/^(utm_|fbclid$|gclid$)/i.test(k)) u.searchParams.delete(k);
    return u.href;
  } catch { return null; }
}
export function hostOf(v) { try { return new URL(v).hostname.toLowerCase().replace(/^www\./, ""); } catch { return ""; } }
export function sameSite(target, candidate) {
  const a = publicHttps(target), b = publicHttps(candidate);
  if (!a || !b || hostOf(a) !== hostOf(b)) return false;
  const path = new URL(a).pathname.replace(/\/$/, "");
  return !path || new URL(b).pathname === path || new URL(b).pathname.startsWith(path + "/");
}
export function externalSite(target, candidate) {
  const a = hostOf(target), b = hostOf(candidate);
  return !!(a && b && a !== b && !b.endsWith("." + a) && !a.endsWith("." + b) && !(a.endsWith(".profitharborai.com") && b.endsWith(".profitharborai.com")));
}
export function brandMention(name, answer) {
  const n = normal(name).replace(/\b(?:llc|inc|ltd|corp)\b/g, "").trim();
  return n.length >= 3 && (" " + normal(answer) + " ").includes(" " + n + " ");
}
// Accept explicit public IPv4 only, screening private, carrier-grade NAT, documentation,
// multicast and other reserved ranges. IPv6-only hosts remain unknown, never verified.
export function publicIPv4(ip) {
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip)) return false;
  const [a,b,c,d] = ip.split(".").map(Number);
  if ([a,b,c,d].some(x => x > 255) || a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 100 && b >= 64 && b <= 127 || a === 169 && b === 254 || a === 172 && b >= 16 && b <= 31 || a === 192 && b === 168) return false;
  if (a === 192 && (b === 0 || b === 88 && c === 99) || a === 198 && (b === 18 || b === 19 || b === 51 && c === 100) || a === 203 && b === 0 && c === 113) return false;
  return true;
}
export function makeQueries(site, name) {
  const topic = clean(site.topic, 100);
  if (topic.length < 4 || brandMention(name, topic) || topic.includes('"') || /\bsite:|https?:|@/i.test(topic)) throw new Error("Enter a generic customer search topic without your brand name, URLs or email addresses.");
  const target = hostOf(site.website);
  const safeName = clean(name, 80).replace(/["\\]/g, "");
  const competitor = clean(site.competitor, 70).replace(/["\\]/g, "");
  if (/\bsite:|https?:|@/i.test(competitor)) throw new Error("Enter a competitor name, not a URL or email address.");
  const queries = [
    {kind:"directory", q: topic + " software directories submit a listing"},
    {kind:"editorial", q: topic + " reviews comparisons best tools"},
    {kind:competitor ? "competitor" : "editorial", q: competitor ? '"' + competitor + '" ' + topic + " reviews alternatives" : topic + " independent publications guides"},
    {kind:"mention", q:'"' + safeName + '" -site:' + target},
    {kind:"visibility", q:"What are the best " + topic + " options?"}
  ];
  return queries;
}
export function normalizeSearch(payload, query) {
  if (!payload || (payload.web !== undefined && (!payload.web || !Array.isArray(payload.web.results)))) throw new Error("Unexpected search response.");
  if (!payload.web && payload.type !== "search") throw new Error("Unexpected search response.");
  const items = payload.web?.results || [];
  const seen = new Set();
  const out = [];
  for (const x of items.slice(0, 10)) {
    const url = publicHttps(x.url);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    out.push({url, title:clean(x.title, 180), snippet:clean(x.description, 500), query:query.q, kind:query.kind});
  }
  // Never claim a rank based on filtered results: rank is only used as a mention proxy.
  return out;
}
export function opportunityRows(results, website) {
  const seen = new Set();
  return results.filter(r => r.kind !== "visibility" && externalSite(website,r.url) && !seen.has(r.url) && seen.add(r.url)).slice(0, 40);
}
// A citation is valid only when its exact source number occurred in the answer.
// Cited does not establish agreement or factual endorsement.
export function visibilitySample(answer, sources, website, name, question) {
  const text = clean(answer, 3000);
  if (!text || !sources.length) return {question, status:"unavailable", provider:"Claude Haiku API + Brave Search", answer:text, sources};
  const citedIds = [...text.matchAll(/\[(\d{1,2})\]/g)].map(m=>Number(m[1]));
  const validIds = citedIds.filter(i=>i>=1 && i<=sources.length);
  if (!validIds.length) return {question,status:"unavailable",provider:"Claude Haiku API + Brave Search",answer:text,sources};
  const host=hostOf(website);
  const escapedHost=host.replace(/[.*+?^$\{\}()|[\]\\]/g,"\\$&");
  const hostMention=host && new RegExp("(?:^|[^a-z0-9.-])"+escapedHost+"(?:$|[^a-z0-9.-])","i").test(text);
  const mentioned = brandMention(name, text) || !!hostMention;
  const cited = validIds.some(i=>sameSite(website,sources[i-1].url));
  return {question,status:"measured",provider:"Claude Haiku API + Brave Search",answer:text,sources,mentioned,cited};
}
export function visibilityScore(samples) {
  const measured = samples.filter(s=>s.status==="measured");
  return {measured:measured.length, attempted:samples.length, mentioned:measured.filter(s=>s.mentioned).length, cited:measured.filter(s=>s.cited).length, score:measured.length?Math.round(100*measured.filter(s=>s.mentioned||s.cited).length/measured.length):null};
}
export function markBacklink(previous, result, priorStatus = "") {
  const ever = !!previous || result.status === "verified";
  // Require two consecutive complete negative static checks. An unknown interrupts them.
  return {status:result.status==="not_found" && ever && ["not_found","lost"].includes(priorStatus)?"lost":result.status,ever_verified:ever,evidence:result.evidence||null};
}
// parse5 AST only. Ignore inert content and cross-site base URL tricks.
export function findBacklink(tree, page, website) {
  let base = page;
  const walk = function*(node) {
    if (["script","style","template","noscript","textarea"].includes(node.tagName)) return;
    yield node;
    for (const child of node.childNodes || []) yield* walk(child);
  };
  const attrs = n => Object.fromEntries((n.attrs || []).map(a=>[a.name,a.value]));
  for (const node of walk(tree)) if(node.tagName === "base" && attrs(node).href) {
    try { base = new URL(attrs(node).href, page).href; } catch { /* invalid base */ }
    break;
  }
  for (const node of walk(tree)) {
    if (node.tagName !== "a") continue;
    const a = attrs(node); if (!a.href) continue;
    let href; try { href = new URL(a.href,base).href; } catch { continue; }
    if (sameSite(website,href)) return {target:publicHttps(href),rel:clean(a.rel,100),anchor:clean([...walk(node)].filter(n=>n.nodeName==="#text").map(n=>n.value).join(" "),160)};
  }
  return null;
}
export function canReserve(meter, bucket, amount, cap = LIMIT.total) {
  if (!(bucket in PRICE) || amount !== PRICE[bucket] || !Number.isInteger(cap) || cap < 0 || cap > LIMIT.total) return false;
  const spent = Object.keys(PRICE).reduce((s,k)=>s+Number(meter[k]||0),0);
  return Number(meter[bucket]||0)+amount <= LIMIT[bucket] && spent+amount<=cap;
}
