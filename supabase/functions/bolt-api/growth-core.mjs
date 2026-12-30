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

export const OPPORTUNITY_TYPES = Object.freeze([
  "directory", "marketplace", "launch_platform", "industry_directory",
  "comparison", "editorial", "partnership", "competitor", "mention"
]);

const EMAIL_SIMPLE_RE = /^[^\s@<>,;"']+@[^\s@<>,;"']+\.[a-z]{2,}$/i;

export function validateProductProfile(input = {}) {
  const productName = clean(input.product_name ?? input.productName ?? input.name, 80);
  const rawWebsite = publicHttps(input.website);
  if (!productName || !rawWebsite) throw new Error("Product name and a public HTTPS website are required.");
  const u = new URL(rawWebsite); u.search = ""; u.hash = "";
  const website = u.href;
  const contactEmail = clean(input.contact_email ?? input.contactEmail ?? "support@profitharborai.com", 160).toLowerCase();
  if (!EMAIL_SIMPLE_RE.test(contactEmail)) throw new Error("Enter a valid business contact email.");
  const arr = (v, maxItems = 20, maxLen = 120) =>
    (Array.isArray(v) ? v : String(v ?? "").split(/[\n,]+/))
      .map(x => clean(x, maxLen)).filter(Boolean).slice(0, maxItems);
  const logoRaw = clean(input.logo_url ?? input.logoUrl ?? "", 500);
  const logoUrl = logoRaw ? publicHttps(logoRaw) : "";
  if (logoRaw && !logoUrl) throw new Error("Logo URL must be a public HTTPS URL.");
  const shots = (Array.isArray(input.screenshot_urls ?? input.screenshotUrls) ? (input.screenshot_urls ?? input.screenshotUrls) : [])
    .map(x => publicHttps(x)).filter(Boolean).slice(0, 10);
  return {
    product_name: productName,
    website,
    company_name: clean(input.company_name ?? input.companyName ?? "ProfitHarbor AI LLC", 120),
    short_description: clean(input.short_description ?? input.shortDescription ?? input.summary ?? "", 300),
    detailed_description: clean(input.detailed_description ?? input.detailedDescription ?? "", 2500),
    features: arr(input.features, 25, 160),
    pricing_info: clean(input.pricing_info ?? input.pricingInfo ?? "", 400),
    trial_info: clean(input.trial_info ?? input.trialInfo ?? "", 300),
    target_customers: clean(input.target_customers ?? input.targetCustomers ?? "", 400),
    categories: arr(input.categories, 15, 80),
    keywords: arr(input.keywords, 30, 80),
    logo_url: logoUrl || "",
    screenshot_urls: shots,
    contact_email: contactEmail,
    contact_name: clean(input.contact_name ?? input.contactName ?? "", 100),
    competitors: arr(input.competitors, 15, 80),
    approved_content: input.approved_content && typeof input.approved_content === "object" && !Array.isArray(input.approved_content)
      ? input.approved_content : {}
  };
}

export function makeExpandedQueries(site, product = {}) {
  const base = makeQueries(site, product.product_name || product.name || "");
  const topic = clean(site.topic, 100);
  const cats = Array.isArray(product.categories) && product.categories.length
    ? clean(product.categories[0], 60) : topic;
  return [
    ...base.slice(0, 4),
    { kind: "marketplace", q: `${topic} saas marketplace app directory submit` },
    { kind: "launch_platform", q: `${cats} startup launch platform product directory free` },
    { kind: "partnership", q: `${cats} integration partner directory ecosystem` },
    base[4]
  ];
}

const LINK_FARM_RE = /\b(?:buy backlinks|cheap backlinks|link farm|pbn|private blog network|free backlinks list|link exchange|reciprocal links?|dofollow links for sale|guest post marketplace|paid link placement)\b/i;
const PAID_LISTING_RE = /\b(?:listing fee|paid listing|sponsored listing|pay to list|expedited review fee|\$\d+\s*(?:\/|\s*per\s*)?\s*(?:listing|review|submission|month|year)|pricing starts at|upgrade to publish)\b/i;
// Require evidence about submitting/listing a product, not "for free" in product pricing.
const FREE_LISTING_RE = /\b(?:free\s+(?:(?:basic|standard|vendor|product|software|business)\s+)?(?:listing|submission)\b|submit(?:ted)?\s+for\s+free\b|(?:submit|list|add|register)\s+(?:(?:your|a|an|the)\s+)?(?:[\w-]+\s+){0,4}(?:tool|product|software|app|company|business|listing|service|startup)\s+(?:for\s+)?free\b|no\s+(?:listing|submission|review|vendor registration)\s+(?:fees?|charges?)\b|no\s+(?:fees?|charges?)\s+to\s+(?:submit|list|add|register)\b|free\s+to\s+(?:list|submit)\b)/i;
const DIRECTORY_INVITE_RE = /\b(?:submit|add (?:your )?(?:tool|product|software|app|company|listing)|list your|get listed|suggest a tool|claim your listing|editorial submission|directory)\b/i;
const OFF_TOPIC_RE = /\b(?:mythology|greek god|zeus slot|casino|gambling|betting|crypto token|airdrop|minecraft|fortnite|anime)\b/i;

export function classifyOpportunity(item, product = {}, existingKeys = new Set()) {
  const url = publicHttps(item?.url || item?.source_url);
  if (!url) {
    return {
      opportunityType: "directory", eligibility: "ineligible", intakeRoute: "blocked",
      feeStatus: "unknown", feeEvidence: "", relevanceScore: 0,
      qualificationReason: "Invalid or non-public HTTPS URL.", directoryKey: "", isDuplicate: false
    };
  }
  const host = hostOf(url);
  const title = clean(item.title, 200);
  const snippet = clean(item.snippet, 500);
  const text = `${title} ${snippet} ${url}`;
  const isDuplicate = existingKeys.has(host) || existingKeys.has(url);

  if (LINK_FARM_RE.test(text)) {
    return {
      opportunityType: "directory", eligibility: "ineligible", intakeRoute: "blocked",
      feeStatus: "unknown", feeEvidence: "Matched link-farm / paid-link pattern.",
      relevanceScore: 0, qualificationReason: "Rejected: suspected link farm or paid link scheme.",
      directoryKey: host, isDuplicate
    };
  }
  if (OFF_TOPIC_RE.test(text) && !/\b(?:accounting|bookkeeping|invoicing|finance|saas|software|business)\b/i.test(text)) {
    return {
      opportunityType: item.kind || "mention", eligibility: "ineligible", intakeRoute: "blocked",
      feeStatus: "unknown", feeEvidence: "", relevanceScore: 5,
      qualificationReason: "Rejected: unrelated same-name entity.", directoryKey: host, isDuplicate
    };
  }

  let opportunityType = OPPORTUNITY_TYPES.includes(item.kind) ? item.kind : "directory";
  if (/\b(?:marketplace|app store|integrations)\b/i.test(text)) opportunityType = "marketplace";
  else if (/\b(?:product hunt|launch|betalist|startup directory|indie)\b/i.test(text)) opportunityType = "launch_platform";
  else if (/\b(?:vs\.?|alternatives?|comparison|compare|top \d+|best )\b/i.test(title)) opportunityType = "comparison";
  else if (/\b(?:accounting|bookkeeping|fintech|invoicing|tax)\b/i.test(text) && /\b(?:directory|list|software)\b/i.test(text)) opportunityType = "industry_directory";
  else if (/\b(?:vs\.?|alternatives?|comparison|compare|top \d+|best )\b/i.test(text)) opportunityType = "comparison";
  else if (/\b(?:partner|partnership|co-marketing|integration)\b/i.test(text)) opportunityType = "partnership";

  // A negated fee ("no listing fee") is not a paid-listing advertisement.
  // Still reject any other independent paid indicator in the same evidence.
  const paidMatch = [...text.matchAll(new RegExp(PAID_LISTING_RE.source, "gi"))]
    .find(match => !/\bno\s+$/i.test(text.slice(0,match.index)));
  if (paidMatch) {
    return {
      opportunityType, eligibility: "ineligible", intakeRoute: "paid_rejected",
      feeStatus: "paid", feeEvidence: clean(paidMatch[0], 120),
      relevanceScore: 40, qualificationReason: `Rejected by default: paid listing indicator (${clean(paidMatch[0], 80)}).`,
      directoryKey: host, isDuplicate
    };
  }

  const freeMatch = FREE_LISTING_RE.exec(text);
  const feeStatus = freeMatch ? "free" : "unknown";
  const feeEvidence = freeMatch ? clean(freeMatch[0], 120) : "";

  const keywords = [
    ...(Array.isArray(product.keywords) ? product.keywords : []),
    ...(Array.isArray(product.categories) ? product.categories : []),
    product.target_customers || "",
    "accounting", "bookkeeping", "invoicing", "small business", "software", "saas"
  ].map(x => normal(x)).filter(x => x.length >= 3);
  const normText = normal(text);
  const hits = keywords.filter(k => normText.includes(k)).length;
  const invite = DIRECTORY_INVITE_RE.test(text);
  const relevanceScore = Math.min(100, 25 + hits * 15 + (invite ? 25 : 0) + (feeStatus === "free" ? 10 : 0));

  let intakeRoute = "unknown";
  if (opportunityType === "editorial" || opportunityType === "comparison" || opportunityType === "partnership" || opportunityType === "mention") {
    intakeRoute = "email_pitch";
  } else if (invite || freeMatch) {
    intakeRoute = "manual";
  }

  const eligibility = isDuplicate
    ? "ineligible"
    : (relevanceScore >= 45 && (invite || feeStatus === "free" || opportunityType !== "directory"))
      ? "eligible"
      : "needs_review";

  const qualificationReason = isDuplicate
    ? "Duplicate domain or URL already recorded."
    : eligibility === "eligible"
      ? `Relevant ${opportunityType.replace("_", " ")} (${relevanceScore}/100)${feeStatus === "free" ? ", free submission indicated" : ""}.`
      : "Needs owner review to verify relevance, intake route, and fee policy.";

  return {
    opportunityType, eligibility, intakeRoute, feeStatus, feeEvidence,
    relevanceScore, qualificationReason, directoryKey: host, isDuplicate
  };
}

export function parseRelAttributes(rel) {
  const tokens = String(rel || "").toLowerCase().split(/\s+/).filter(Boolean);
  const attrs = [];
  if (tokens.includes("nofollow")) attrs.push("nofollow");
  if (tokens.includes("sponsored")) attrs.push("sponsored");
  if (tokens.includes("ugc")) attrs.push("ugc");
  if (!attrs.length) attrs.push("follow");
  return attrs.join(" ");
}

const SHORTENER_OR_TRACKER_HOSTS = new Set([
  "bit.ly", "tinyurl.com", "t.co", "ow.ly", "is.gd", "buff.ly", "rb.gy", "lnkd.in", "goo.gl", "cutt.ly"
]);
const FREE_WEBMAIL_HOSTS = new Set([
  "gmail.com", "yahoo.com", "outlook.com", "hotmail.com", "aol.com", "icloud.com", "proton.me", "protonmail.com"
]);

export function isFreeWebmailHost(host) {
  return FREE_WEBMAIL_HOSTS.has(String(host || "").toLowerCase().replace(/^www\./, ""));
}

const SENSITIVE_PARAM_RE = /^(?:utm_|fbclid$|gclid$|mc_cid$|mc_eid$|token$|verify_?token$|auth$|code$|otp$|key$|secret$|sig$|signature$|session$|reset$|password$|hash$)/i;

export function isSafeEmailListingUrl(value) {
  const u = publicHttps(value);
  if (!u) return null;
  const parsed = new URL(u);
  const host = hostOf(u);
  if (!host || host.endsWith("profitharborai.com")) return null;
  if (SHORTENER_OR_TRACKER_HOSTS.has(host) || /^(?:click|track|trk|email|links?|go)\./i.test(host)) return null;
  if (/\/(?:unsubscribe|opt-?out|preferences|track|pixel|open)\b/i.test(parsed.pathname)) return null;
  for (const k of [...parsed.searchParams.keys()]) {
    if (SENSITIVE_PARAM_RE.test(k)) parsed.searchParams.delete(k);
  }
  return parsed.href;
}

export function redactSensitiveTokens(text) {
  return String(text || "")
    .replace(/([?&](?:token|verify_?token|auth|code|otp|key|api_?key|secret|sig|signature|session|reset|password|hash)=)[^&\s]+/gi, "$1[REDACTED]")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, "Bearer [REDACTED]")
    .replace(/((?:verification\s+code|otp|passcode|password|api[_\s-]?key|secret|token)\s*[:=#]?\s*)[A-Za-z0-9._-]{4,64}/gi, "$1[REDACTED]");
}

export function isBusinessMailboxRecipient(to, expected = "support@profitharborai.com") {
  const normalized = clean(to, 200).toLowerCase();
  const target = clean(expected, 200).toLowerCase();
  return !!normalized && (normalized === target || normalized.includes(`<${target}>`));
}

export function categorizeBusinessEmail({ messageId = "", from = "", to = "support@profitharborai.com", subject = "", body = "", receivedAt = null } = {}) {
  const subj = clean(subject, 300);
  const txt = clean(body, 8000);
  const combined = `${subj}\n${txt}`;
  const urls = [];
  for (const m of combined.matchAll(/https?:\/\/[^\s<>"')]+/gi)) {
    const raw = m[0].replace(/[.,;:!?]+$/, "");
    const safe = isSafeEmailListingUrl(raw);
    if (safe) urls.push(safe);
  }
  const uniqueUrls = [...new Set(urls)];
  const refMatch = /(?:receipt|confirmation|submission|reference)\s*(?:id|#|no\.?|number|:)\s*[:#]?\s*([A-Za-z0-9_-]{1,64})/i.exec(combined);
  // Detect a requested publishing/listing fee before generic editorial approval.
  // These must be routed to a fee approval, never interpreted as approval to pay.
  const feeRequested = /\b(?:payment required|fee required|paid plan required|(?:processing|publishing|listing|submission)\s+fee\s+(?:of|is|required)|to complete\s+(?:the|your)\s+listing[\s\S]{0,120}\bfee|(?:go live|publish|listed)[\s\S]{0,55}\b(?:after|upon|of)\s+payment)\b/i.test(combined);
  let category = "unclassified";
  if (feeRequested) {
    category = "info_request"; // Existing DB enum; feeRequested takes precedence in the approval center.
  } else if (/\b(?:is now live|has been published|listing is live|listing live|published at|published your listing|view your listing)\b/i.test(combined)) {
    category = "published";
  } else if (/\b(?:verify your email|confirm your email|verification code|click to verify|confirm your listing|email verification|reply to (?:this|the) email to confirm|reply to confirm)\b/i.test(combined)) {
    category = "verification_request";
  } else if (/\b(?:listing (?:was |has been )?approved|submission approved|accepted your listing)\b/i.test(combined)) {
    category = "approval";
  } else if (/\b(?:rejected|declined|not approved|cannot list|does not meet|fee required|paid plan required)\b/i.test(combined)) {
    category = "rejection";
  } else if (/\b(?:additional information|more details|please provide|send us your logo|missing information)\b/i.test(combined)) {
    category = "info_request";
  } else if (/\b(?:thank you for submitting|submission received|we received your|under editorial review|editorial review|acknowledged)\b/i.test(combined)) {
    category = "acknowledgement";
  }
  return {
    message_id: clean(messageId, 200) || `email-${Date.now()}`,
    sender_email: clean(/<([^<>\s]+@[^<>\s]+)>/.exec(String(from))?.[1] || from, 200).toLowerCase(),
    recipient_email: clean(to, 200).toLowerCase() || "support@profitharborai.com",
    subject: clean(redactSensitiveTokens(subj),300),
    category,
    feeRequested,
    receipt_ref: refMatch ? clean(refMatch[1], 64) : null,
    extracted_url: uniqueUrls[0] || null,
    extracted_urls: uniqueUrls,
    snippet: clean(redactSensitiveTokens(txt), 500),
    received_at: receivedAt || new Date().toISOString()
  };
}

// A review/approval is not a submission, payment, or confirmation email.
// In particular, no approval-only action may put an existing receipt back in
// the submission queue or turn a fee notice into permission to spend.
export function approvalNextSubmissionStatus(sub,approval,decision){
  if(!sub)return null;
  const current=sub.status;
  if(["published","rejected","paused","blocked"].includes(current))return current;
  if(approval?.category==="listing_fee"||sub.fee_status==="paid")return "needs_approval";
  if(current==="uncertain_delivery")return current;
  const recorded=["submitted","acknowledged","awaiting_verification","editorial_review","approved"].includes(current);
  if(recorded)return current;
  if(sub.receipt_id||sub.submitted_at)return sub.verification_status==="pending"?"awaiting_verification":"submitted";
  if(decision==="rejected"&&approval?.category==="external_publishing")return "rejected";
  if(approval?.category==="external_publishing"&&approval?.processing_mode==="manual"&&
    sub.fee_status==="free"&&sub.eligibility==="eligible"&&sub.payload?.productName)return "prepared";
  return current;
}
