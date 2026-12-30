import { resolve4 } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import { checkServerIdentity } from "node:tls";
import { Buffer } from "node:buffer";
import { clean, hostOf, publicHttps, publicIPv4, isBusinessMailboxRecipient } from "./growth-core.mjs";

export const INITIAL_ZEUS_ONE_SUBMISSIONS = Object.freeze([
  {
    directory_key: "b2breviewlab.com",
    directory_name: "B2B Review Lab",
    source_url: "https://b2breviewlab.com/",
    intake_route: "permitted_form",
    adapter_key: "manual_prepared",
    status: "acknowledged",
    receipt_id: "",
    receipt_data: {
      evidenceSource: "production_pilot_2026_12_30",
      verified: false,
      note: "Official no-fee editorial request acknowledged on 2026-12-30. No public listing URL yet."
    }
  },
  {
    directory_key: "thetooldirectory.com",
    directory_name: "The Tool Directory",
    source_url: "https://thetooldirectory.com/",
    intake_route: "manual",
    adapter_key: "manual_prepared",
    status: "editorial_review",
    receipt_id: "",
    receipt_data: {
      evidenceSource: "production_pilot_2026_12_30",
      verified: false,
      note: "Submitted for editorial review."
    }
  },
  {
    directory_key: "saasdirectory.io",
    directory_name: "SaaSDirectory.io",
    source_url: "https://saasdirectory.io/",
    intake_route: "manual",
    adapter_key: "manual_prepared",
    status: "submitted",
    receipt_id: "",
    receipt_data: {
      evidenceSource: "production_pilot_2026_12_30",
      verified: false,
      note: "Request sent; awaiting further confirmation."
    }
  }
]);

// Explicitly permitted directory integrations only.
// B2B Review Lab automatic submission is disabled until its permitted endpoint and field schema are verified.
// Official Stepthrough SaaS API (separate from the AI directory). Exact routes only.
export const STEPTHROUGH_SUBMIT_URL = "https://jlofvdsritonrhigsqjf.supabase.co/functions/v1/saas-submit";
const STEPTHROUGH_VALIDATE_URL = STEPTHROUGH_SUBMIT_URL + "/validate";
const STEPTHROUGH_CHECK_URL = STEPTHROUGH_SUBMIT_URL + "/check";

// Generic URLs still reject hosted database/API domains. Only these explicitly
// documented vendor routes are exempted, with method and query restrictions.
function permittedStepthroughUrl(value, method) {
  if (method === "POST" && [STEPTHROUGH_SUBMIT_URL, STEPTHROUGH_VALIDATE_URL].includes(value)) return value;
  if (method !== "GET") return null;
  try {
    const u = new URL(value);
    const keys = [...u.searchParams.keys()];
    if (u.username || u.password || u.port || u.hash || u.origin + u.pathname !== STEPTHROUGH_CHECK_URL ||
      keys.length !== 1 || keys[0] !== "website_url" ||
      u.searchParams.get("website_url") !== "https://zeusone.profitharborai.com/") return null;
    return u.href;
  } catch { return null; }
}


export const PERMITTED_DIRECTORY_ADAPTERS = Object.freeze({
  "ynteractive.com": Object.freeze({
    adapterKey: "stepthrough_saas_api",
    intakeRoute: "api",
    name: "Stepthrough SaaS directory",
    allowedSubmitUrls: Object.freeze([STEPTHROUGH_SUBMIT_URL]),
    defaultSubmitUrl: STEPTHROUGH_SUBMIT_URL,
    requiresApproval: false,
    supportsAutomatedSubmit: true
  }),
  "b2breviewlab.com": {
    adapterKey: "manual_prepared",
    intakeRoute: "manual",
    name: "B2B Review Lab",
    allowedSubmitUrls: [],
    requiresApproval: false,
    supportsAutomatedSubmit: false
  },
  "kurums.com": {
    adapterKey: "manual_prepared",
    intakeRoute: "manual",
    name: "Kurums Accounting Directory",
    allowedSubmitUrls: [],
    requiresApproval: false,
    supportsAutomatedSubmit: false
  }
});

export function isPermittedSubmissionEndpoint(directoryKey, endpointUrl, registry = PERMITTED_DIRECTORY_ADAPTERS) {
  const safe = publicHttps(endpointUrl) || (directoryKey==="ynteractive.com" && endpointUrl===STEPTHROUGH_SUBMIT_URL ? STEPTHROUGH_SUBMIT_URL : null);
  if (!safe) return false;
  const spec = registry[String(directoryKey || "").toLowerCase()];
  if (!spec || !spec.supportsAutomatedSubmit || !Array.isArray(spec.allowedSubmitUrls) || !spec.allowedSubmitUrls.length) {
    return false;
  }
  const normalizedTarget = new URL(safe).href;
  return spec.allowedSubmitUrls.some(allowed => {
    const safeAllowed = publicHttps(allowed) || (directoryKey==="ynteractive.com" && allowed===STEPTHROUGH_SUBMIT_URL ? STEPTHROUGH_SUBMIT_URL : null);
    return !!safeAllowed && new URL(safeAllowed).href === normalizedTarget;
  });
}

export function resolveDirectoryAdapter(sourceUrl, opportunity = {}, registry = PERMITTED_DIRECTORY_ADAPTERS) {
  const host = hostOf(sourceUrl);
  if (registry[host]) {
    return { ...registry[host], directoryKey: host };
  }
  return {
    adapterKey: "manual_prepared",
    intakeRoute: "manual",
    name: clean(opportunity?.title || host, 120),
    directoryKey: host,
    allowedSubmitUrls: [],
    requiresApproval: false,
    supportsAutomatedSubmit: false
  };
}

export function buildSubmissionPayload(product = {}, opportunity = {}) {
  const p = product || {};
  return {
    productName: clean(p.product_name, 80),
    website: p.website || "",
    companyName: clean(p.company_name || "ProfitHarbor AI LLC", 120),
    shortDescription: clean(p.short_description, 300),
    detailedDescription: clean(p.detailed_description, 2500),
    features: Array.isArray(p.features) ? p.features.slice(0, 15) : [],
    pricingInfo: clean(p.pricing_info, 400),
    trialInfo: clean(p.trial_info, 300),
    targetCustomers: clean(p.target_customers, 400),
    categories: Array.isArray(p.categories) ? p.categories.slice(0, 10) : [],
    keywords: Array.isArray(p.keywords) ? p.keywords.slice(0, 15) : [],
    logoUrl: p.logo_url || "",
    screenshotUrls: Array.isArray(p.screenshot_urls) ? p.screenshot_urls.slice(0, 5) : [],
    contactEmail: clean(p.contact_email || "support@profitharborai.com", 160),
    contactName: clean(p.contact_name, 100),
    targetDirectoryUrl: opportunity?.source_url || ""
  };
}

export function buildManualInstructions(adapter = {}, payload = {}, opportunity = {}) {
  const safePayload = payload || {};
  const cats = Array.isArray(safePayload.categories) ? safePayload.categories.join(", ") : "";
  const target = publicHttps(opportunity?.source_url) || "";
  return {
    targetUrl: target,
    directoryName: adapter?.name || adapter?.directoryKey || "Directory",
    steps: [
      `Open ${target || adapter?.directoryKey || "the directory page"} and verify the submission is free and complies with directory terms.`,
      "Complete any required account creation, email verification, or CAPTCHA directly on the directory site.",
      "Copy the approved product fields from the payload below and submit the listing.",
      "Return to Approval Center to record your genuine confirmation receipt ID (or published URL if live) and resume tracking."
    ],
    fields: {
      productName: safePayload.productName || "",
      website: safePayload.website || "",
      companyName: safePayload.companyName || "ProfitHarbor AI LLC",
      shortDescription: safePayload.shortDescription || "",
      detailedDescription: safePayload.detailedDescription || "",
      pricingInfo: safePayload.pricingInfo || "",
      trialInfo: safePayload.trialInfo || "",
      categories: cats,
      contactEmail: safePayload.contactEmail || "support@profitharborai.com"
    }
  };
}

export function detectSubmissionBlockers(opportunity = {}, product = {}) {
  if (!product?.approved) {
    return {
      blocked: true,
      approvalCategory: "missing_product_info",
      reason: "Product profile must be reviewed and approved by the owner before submission."
    };
  }
  if (!clean(product.short_description, 300) || !clean(product.contact_email, 160)) {
    return {
      blocked: true,
      approvalCategory: "missing_product_info",
      reason: "Complete short description and business contact email in the Product Library first."
    };
  }
  if (opportunity?.eligibility && opportunity.eligibility !== "eligible") {
    return {
      blocked: true,
      approvalCategory: "uncertain_submission",
      reason: `Opportunity eligibility is '${opportunity.eligibility}' and requires owner review.`
    };
  }
  if (opportunity?.fee_status === "paid" || opportunity?.intake_route === "paid_rejected") {
    return {
      blocked: true,
      approvalCategory: "listing_fee",
      reason: `Listing fee detected (${clean(opportunity.fee_evidence || "paid placement", 100)}). Owner approval required.`
    };
  }
  if (opportunity?.fee_status && opportunity.fee_status !== "free") {
    return {
      blocked: true,
      approvalCategory: "listing_fee",
      reason: "Free-listing status is not confirmed yet. Confirm no fee is required before submission."
    };
  }
  const snippet = `${opportunity?.title || ""} ${opportunity?.snippet || ""}`;
  if (/\b(?:captcha|recaptcha|turnstile|human verification)\b/i.test(snippet)) {
    return {
      blocked: true,
      approvalCategory: "captcha_challenge",
      reason: "Directory requires CAPTCHA or human verification challenge."
    };
  }
  if (/\b(?:terms of service agreement|exclusive rights|legal consent|sign in to submit|create an account)\b/i.test(snippet)) {
    return {
      blocked: true,
      approvalCategory: "account_verification",
      reason: "Directory requires account creation or explicit legal consent."
    };
  }
  return { blocked: false, approvalCategory: null, reason: "" };
}

export async function assertPublicDns(targetUrl, resolve = resolve4) {
  const u = new URL(targetUrl);
  const ips = await Promise.race([
    resolve(u.hostname),
    new Promise((_, reject) => setTimeout(() => reject(new Error("DNS resolution timed out.")), 3000))
  ]);
  if (!Array.isArray(ips) || !ips.length || ips.some(ip => !publicIPv4(ip))) {
    throw new Error("Blocked non-public or unresolved destination address (SSRF guard).");
  }
  return ips[0];
}

export async function pinnedHttpsRequest(targetUrl, { method = "GET", headers = {}, body = null, resolve = resolve4, https = httpsRequest, maxBytes = 250000, stepthrough = false } = {}) {
  const safe = publicHttps(targetUrl) || (stepthrough ? permittedStepthroughUrl(targetUrl,method) : null);
  if (!safe) throw new Error("Unsupported URL.");
  const ip = await assertPublicDns(safe, resolve);
  const u = new URL(safe);
  const buf = body == null ? null : Buffer.from(String(body), "utf8");
  return await new Promise((ok, fail) => {
    let finished = false;
    let timer;
    const done = (err, result) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      err ? fail(err) : ok(result);
    };
    const req = https({
      hostname: ip,
      port: 443,
      servername: u.hostname,
      method,
      path: u.pathname + u.search,
      agent: false,
      rejectUnauthorized: true,
      checkServerIdentity: (_h, cert) => checkServerIdentity(u.hostname, cert),
      headers: {
        Host: u.hostname,
        "Accept-Encoding": "identity",
        Connection: "close",
        ...(buf ? { "Content-Length": String(buf.byteLength) } : {}),
        ...headers
      }
    }, res => {
      const status = res.statusCode || 0;
      const chunks = [];
      let size = 0;
      res.on("data", chunk => {
        size += chunk.length;
        if (size > maxBytes) {
          res.destroy();
          req.destroy();
          done(new Error("Response exceeded size limit."));
        } else {
          chunks.push(chunk);
        }
      });
      res.once("aborted", () => done(new Error("Incomplete response.")));
      res.once("error", e => done(e));
      res.once("end", () => {
        if (!res.complete) return done(new Error("Incomplete response."));
        done(null, { status, ok: status >= 200 && status < 300, text: Buffer.concat(chunks).toString("utf8") });
      });
    });
    req.once("error", e => done(e));
    timer = setTimeout(() => { req.destroy(); done(new Error("Pinned HTTPS request timed out.")); }, 10000);
    if (buf) req.write(buf);
    req.end();
  });
}

async function readBoundedText(response, maxBytes = 250000) {
  if (typeof response.text === "string") return response.text.slice(0, maxBytes);
  if (!response.body) return "";
  const reader = response.body.getReader();
  let total = 0;
  const chunks = [];
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) throw new Error("Directory response exceeded size limit.");
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const merged = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) { merged.set(c, pos); pos += c.byteLength; }
  return new TextDecoder().decode(merged);
}

const NEGATIVE_RESPONSE_RE = /\b(?:rejected|declined|failed|not accepted|invalid submission|could not be submitted|error occurred|denied|blocked|payment required|fee required|required field|try again)\b/i;
const GENUINE_CONFIRMATION_RE = /\b(?:submission received|thank you for submitting|request acknowledged|listing (?:created|submitted|received)|confirmation\s*(?:id|number|#)\s*[:#]?\s*[A-Za-z0-9_-]{4,})\b/i;

function stepthroughRequestOptions(fetcher, resolve, https) {
  // Tests can supply fetcher; production uses the DNS-pinned HTTPS implementation.
  return async (url, method, data = null) => {
    const headers = {"User-Agent":"BoltGrowthBot/1.0", "Accept":"application/json", ...(data?{"Content-Type":"application/json"}:{})};
    const body = data ? JSON.stringify(data) : null;
    if (!permittedStepthroughUrl(url,method)) throw new Error("Invalid Stepthrough API route.");
    if (!fetcher && method==="POST") return pinnedHttpsRequest(url,{method,headers,body,resolve,https,maxBytes:100000,stepthrough:true});
    // The public, credential-free GET is an exact fixed provider endpoint (not a discovered URL).
    // Native edge fetch avoids node:https/DNS compatibility problems; POST remains DNS-pinned.
    if(fetcher)await assertPublicDns(url,resolve);
    const res = await (fetcher||fetch)(url,{method,headers,...(body?{body}:{}),redirect:"error",signal:AbortSignal.timeout(10000)});
    return {status:res.status,ok:res.ok,text:await readBoundedText(res,100000)};
  };
}
const stepthroughJson = response => {
  try {
    const data=JSON.parse(response.text);
    return data && typeof data==="object" && !Array.isArray(data) ? data : null;
  } catch {return null;}
};
function stepthroughFeeOrBlock(response) {
  if (response.status===402 || /\b(?:payment required|listing fee|publishing fee|fee required)\b/i.test(response.text)) return "listing_fee";
  if ([401,403].includes(response.status) || /\b(?:captcha|verify you are human|login required)\b/i.test(response.text)) return "account_verification";
  return "uncertain_submission";
}
export async function submitStepthrough(adapter,{endpoint,product,opportunity,authorizePost,fetcher=null,resolve=resolve4,https=httpsRequest}={}) {
  const payload=buildSubmissionPayload(product,opportunity);
  const review=(category,description,outcome="needs_approval")=>({
    outcome,status:outcome==="uncertain"?"uncertain_delivery":"needs_approval",payload,error:description,
    approvalNeeded:{category,title:"Review Stepthrough submission",description,processingMode:"manual",estimatedCostMills:0,manualInstructions:buildManualInstructions(adapter,payload,opportunity)}
  });
  // This pilot deliberately supports only the approved Zeus One product and exact known free API.
  if (endpoint!==STEPTHROUGH_SUBMIT_URL || hostOf(opportunity?.source_url)!=="ynteractive.com" ||
      !product?.approved || hostOf(payload.website)!=="zeusone.profitharborai.com" ||
      payload.contactEmail!=="support@profitharborai.com" || opportunity?.eligibility!=="eligible" ||
      opportunity?.fee_status!=="free" || opportunity?.is_duplicate || !payload.shortDescription) {
    return review("uncertain_submission","Stepthrough requires an approved, nonduplicate, explicitly free Zeus One opportunity.");
  }
  const request=stepthroughRequestOptions(fetcher,resolve,https);
  const data={tool_name:payload.productName,website_url:payload.website,email:payload.contactEmail,
    description:payload.shortDescription,category:"Accounting & invoicing",use_case:payload.targetCustomers,via:"ProfitHarbor AI Bolt"};
  // The provider explicitly documents this endpoint as validation-only; duplicate means never POST again.
  let pre;
  try {pre=await request(STEPTHROUGH_VALIDATE_URL,"POST",{...data,dry_run:true});}
  catch {return review("uncertain_submission","Validation-only request unavailable; no listing submission was sent.");}
  const valid=stepthroughJson(pre);
  if (!pre.ok || valid?.ok!==true || valid?.status!=="valid" || valid?.dry_run!==true || valid?.error) {
    return review(stepthroughFeeOrBlock(pre),valid?.status==="duplicate"?"Directory already has a submission for this website; reconcile receipt instead of resubmitting.":"Free validation did not explicitly succeed; no listing submission was sent.");
  }
  // Re-check owner approval, global gate, and lease after network validation, immediately before the only real POST.
  let authorized=false;
  try {authorized=typeof authorizePost==="function" && await authorizePost()===true;}catch{}
  if(!authorized)return review("uncertain_submission","Owner authorization or queue lease changed after validation; no listing submission was sent.");
  let sent;
  try {sent=await request(STEPTHROUGH_SUBMIT_URL,"POST",data);}
  catch {return review("uncertain_submission","Submission response unavailable after POST; reconcile before any retry.","uncertain");}
  const receipt=stepthroughJson(sent);
  if(!sent.ok || receipt?.ok!==true || receipt?.status!=="received" || receipt?.error || receipt?.dry_run===true ||
      !/^[1-9][0-9]{0,18}$/.test(String(receipt?.submission_id??""))) {
    return review(stepthroughFeeOrBlock(sent),"No genuine received receipt after POST; reconcile with Stepthrough before any retry.","uncertain");
  }
  return {outcome:"submitted",status:"awaiting_verification",payload,receiptId:String(receipt.submission_id),
    receiptData:{source:"official_stepthrough_api",vendor_status:"received",verified:false},
    publishedUrl:null,
    approvalNeeded:{category:"account_verification",title:"Stepthrough: confirm listing by email",description:"Wait for the vendor confirmation at the approved business mailbox, verify its sender, and reply if requested. Do not treat the category page as publication.",processingMode:"manual",estimatedCostMills:0}};
}
export async function checkStepthroughPublication(website,{fetcher=null,resolve=resolve4,https=httpsRequest}={}) {
  const safe=publicHttps(website);
  if(!safe || hostOf(safe)!=="zeusone.profitharborai.com")throw new Error("Only the Zeus One pilot website can be checked.");
  const url=new URL(STEPTHROUGH_CHECK_URL);
  url.searchParams.set("website_url",safe);
  const response=await stepthroughRequestOptions(fetcher,resolve,https)(url.href,"GET");
  const data=stepthroughJson(response);
  if(!response.ok || data?.ok!==true || data?.website!==hostOf(safe) || typeof data.listed!=="boolean")return {state:"unknown",listingUrl:null};
  if(data.listed!==true)return {state:"pending",listingUrl:null};
  const listing=publicHttps(data.listing_url);
  if(!listing)return {state:"unknown",listingUrl:null};
  const loc=new URL(listing);
  if(!["ynteractive.com","learn.ynteractive.com"].includes(loc.hostname) || !loc.pathname.startsWith("/content/saas/") || loc.search || loc.hash) {
    return {state:"unknown",listingUrl:null};
  }
  return {state:"listed_candidate",listingUrl:listing};
}

export async function submitWithAdapter(adapter, { endpoint = null, product, opportunity, idempotencyKey, authorizePost, fetcher = null, resolve = resolve4, https = httpsRequest, registry = PERMITTED_DIRECTORY_ADAPTERS } = {}) {
  const payload = buildSubmissionPayload(product, opportunity);
  if (!adapter?.supportsAutomatedSubmit || adapter?.adapterKey === "manual_prepared") {
    return {
      outcome: "prepared",
      status: "prepared",
      payload,
      approvalNeeded: {
        category: "external_publishing",
        title: `Manual submission prepared for ${adapter?.name || "Directory"}`,
        description: "Application payload is ready. Follow the manual instructions on the directory site and record your genuine confirmation receipt.",
        processingMode: "manual",
        estimatedCostMills: 0,
        manualInstructions: buildManualInstructions(adapter, payload, opportunity)
      }
    };
  }

  const requested = endpoint || adapter.defaultSubmitUrl || opportunity?.source_url;
  const targetUrl = publicHttps(requested) || (adapter.adapterKey==="stepthrough_saas_api" && requested===STEPTHROUGH_SUBMIT_URL ? STEPTHROUGH_SUBMIT_URL : null);
  if (!targetUrl || !isPermittedSubmissionEndpoint(adapter.directoryKey, targetUrl, registry)) {
    return {
      outcome: "needs_approval",
      status: "needs_approval",
      payload,
      approvalNeeded: {
        category: "uncertain_submission",
        title: `Unpermitted or invalid endpoint for ${adapter.name}`,
        description: "Automated submissions are restricted to exact allowlisted directory endpoints.",
        processingMode: "manual",
        estimatedCostMills: 0,
        manualInstructions: buildManualInstructions(adapter, payload, opportunity)
      }
    };
  }

  if(adapter.adapterKey==="stepthrough_saas_api"){
    return submitStepthrough(adapter,{endpoint:targetUrl,product,opportunity,authorizePost,fetcher,resolve,https});
  }
  const isJsonApi = adapter.adapterKey === "json_api_directory";
  const headers = {
    "User-Agent": "BoltGrowthBot/1.0",
    "Idempotency-Key": clean(idempotencyKey, 120),
    ...(isJsonApi ? { "Content-Type": "application/json", "Accept": "application/json" } : { "Content-Type": "application/x-www-form-urlencoded", "Accept": "application/json,text/html" })
  };
  const body = isJsonApi
    ? JSON.stringify(payload)
    : new URLSearchParams({
      product_name: payload.productName,
      website: payload.website,
      company_name: payload.companyName,
      short_description: payload.shortDescription,
      detailed_description: payload.detailedDescription,
      pricing: payload.pricingInfo,
      contact_email: payload.contactEmail
    }).toString();

  let status = 0;
  let ok = false;
  let text = "";
  try {
    if (fetcher) {
      await assertPublicDns(targetUrl, resolve);
      const res = await fetcher(targetUrl, {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(10000),
        headers,
        body
      });
      status = res.status;
      ok = res.ok;
      text = await readBoundedText(res);
    } else {
      const res = await pinnedHttpsRequest(targetUrl, { method: "POST", headers, body, resolve, https });
      status = res.status;
      ok = res.ok;
      text = res.text;
    }
  } catch (e) {
    // DNS/pre-flight SSRF blocks fail closed before any POST was transmitted; network/timeout after POST is uncertain_delivery.
    if (/SSRF|non-public|unresolved|Unsupported URL/i.test(String(e?.message || ""))) {
      throw e;
    }
    return {
      outcome: "uncertain",
      status: "uncertain_delivery",
      payload,
      error: clean(e?.message || "Uncertain POST delivery; reconcile outcome before resubmitting.", 200),
      approvalNeeded: {
        category: "uncertain_submission",
        title: `Uncertain delivery for ${adapter.name}`,
        description: "The POST request timed out or disconnected. Reconcile whether the directory received it before resubmitting.",
        processingMode: "manual",
        estimatedCostMills: 0,
        manualInstructions: buildManualInstructions(adapter, payload, opportunity)
      }
    };
  }

  if (status === 402 || /\b(?:payment required|listing fee|\$\d+\s*fee)\b/i.test(text)) {
    return {
      outcome: "needs_approval",
      status: "needs_approval",
      payload,
      approvalNeeded: {
        category: "listing_fee",
        title: `Fee required by ${adapter.name}`,
        description: "The directory requested payment. No charge was authorized.",
        processingMode: "authorized_api",
        estimatedCostMills: 0,
        manualInstructions: buildManualInstructions(adapter, payload, opportunity)
      }
    };
  }
  if (status === 401 || status === 403 || /\b(?:captcha|recaptcha|verify you are human|cloudflare|login required)\b/i.test(text)) {
    const isCaptcha = /\b(?:captcha|recaptcha|verify you are human)\b/i.test(text);
    return {
      outcome: "needs_approval",
      status: "needs_approval",
      payload,
      approvalNeeded: {
        category: isCaptcha ? "captcha_challenge" : "account_verification",
        title: `${isCaptcha ? "CAPTCHA" : "Verification"} required for ${adapter.name}`,
        description: `Directory responded with HTTP ${status}. Owner intervention required; Bolt never bypasses bot protections.`,
        processingMode: "manual",
        estimatedCostMills: 0,
        manualInstructions: buildManualInstructions(adapter, payload, opportunity)
      }
    };
  }
  if (status === 429) {
    return {
      outcome: "retry",
      status: "queued",
      payload,
      error: "Directory rate limited request (HTTP 429)."
    };
  }
  if (status >= 500) {
    return {
      outcome: "uncertain",
      status: "uncertain_delivery",
      payload,
      error: `Directory returned HTTP ${status} after POST; reconcile outcome before resubmitting.`,
      approvalNeeded: {
        category: "uncertain_submission",
        title: `Uncertain HTTP ${status} from ${adapter.name}`,
        description: "Directory returned a server error after POST. Verify whether the listing was received before retrying.",
        processingMode: "manual",
        estimatedCostMills: 0,
        manualInstructions: buildManualInstructions(adapter, payload, opportunity)
      }
    };
  }
  if (!ok) {
    return {
      outcome: "rejected",
      status: "rejected",
      payload,
      error: `Directory declined submission (HTTP ${status}).`
    };
  }

  let parsed = null;
  try { parsed = JSON.parse(text); } catch { /* HTML response */ }

  if (parsed && typeof parsed === "object") {
    const jsonStatusText = `${parsed.status || ""} ${parsed.message || ""} ${parsed.error || ""}`;
    if (parsed.ok === false || parsed.success === false || parsed.accepted === false || parsed.error || NEGATIVE_RESPONSE_RE.test(jsonStatusText)) {
      return {
        outcome: "rejected",
        status: "rejected",
        payload,
        error: clean(parsed.error || parsed.message || parsed.status || "Directory returned a negative JSON response.", 200)
      };
    }
  } else if (NEGATIVE_RESPONSE_RE.test(text)) {
    return {
      outcome: "rejected",
      status: "rejected",
      payload,
      error: "Directory returned a negative HTML response."
    };
  }

  const explicitReceipt = clean(parsed?.receiptId || parsed?.submission_id || parsed?.confirmation_id || parsed?.id || "", 120);
  const textRefMatch = /(?:receipt|confirmation|submission|reference)\s*(?:id|#|no\.?|number)\s*[:#]?\s*([A-Za-z0-9_-]{4,64})/i.exec(text);
  const genuineReceiptId = explicitReceipt || (textRefMatch ? clean(textRefMatch[1], 120) : "");
  const ackText = `${parsed?.status || ""} ${parsed?.message || ""} ${text}`;
  const hasConfirmationPhrase = GENUINE_CONFIRMATION_RE.test(ackText);

  // Never fabricate receipts or assume HTTP 200 means acceptance.
  if (!genuineReceiptId) {
    return {
      outcome: "needs_approval",
      status: "needs_approval",
      payload,
      approvalNeeded: {
        category: "uncertain_submission",
        title: `Unconfirmed HTTP ${status} response from ${adapter.name}`,
        description: "Directory did not return a genuine receipt or confirmation ID. Verify manually before marking submitted.",
        processingMode: "manual",
        estimatedCostMills: 0,
        manualInstructions: buildManualInstructions(adapter, payload, opportunity)
      }
    };
  }

  const publishedUrl = parsed?.publishedUrl ? publicHttps(parsed.publishedUrl) : null;
  const isAck = /\b(?:acknowledged|received|under review|pending review)\b/i.test(ackText) || hasConfirmationPhrase;

  return {
    outcome: "submitted",
    status: isAck ? "acknowledged" : "submitted",
    payload,
    receiptId: genuineReceiptId,
    receiptData: parsed || { httpStatus: status, confirmedByPhrase: hasConfirmationPhrase, snippet: clean(text, 300) },
    publishedUrl
  };
}

// Read-only authenticated business mailbox polling (never modifies or deletes messages).
export async function fetchMailboxMessages({ mailboxUrl, readToken, expectedRecipient = "support@profitharborai.com", fetcher = null, resolve = resolve4, https = httpsRequest } = {}) {
  const safeUrl = publicHttps(mailboxUrl);
  if (!safeUrl || !clean(readToken, 500)) {
    throw new Error("Authenticated read-only mailbox URL and token are required.");
  }
  const headers = {
    "Authorization": `Bearer ${readToken}`,
    "Accept": "application/json",
    "User-Agent": "BoltGrowthMailMonitor/1.0"
  };
  let raw = "";
  if (fetcher) {
    await assertPublicDns(safeUrl, resolve);
    const res = await fetcher(safeUrl, {
      method: "GET",
      redirect: "error",
      signal: AbortSignal.timeout(10000),
      headers
    });
    if (!res.ok) throw new Error(`Mailbox read failed (HTTP ${res.status}).`);
    raw = await readBoundedText(res, 500000);
  } else {
    const res = await pinnedHttpsRequest(safeUrl, { method: "GET", headers, resolve, https, maxBytes: 500000 });
    if (!res.ok) throw new Error(`Mailbox read failed (HTTP ${res.status}).`);
    raw = res.text;
  }
  const data = JSON.parse(raw);
  const list = Array.isArray(data?.messages) ? data.messages : Array.isArray(data?.items) ? data.items : Array.isArray(data) ? data : [];
  return list
    .slice(0, 50)
    .filter(m => isBusinessMailboxRecipient(m.to || m.recipient || "", expectedRecipient))
    .map(m => ({
      messageId: clean(m.messageId || m.id || "", 200),
      from: clean(m.from || m.sender || "", 200),
      to: clean(m.to || m.recipient || "", 200),
      subject: clean(m.subject || "", 300),
      body: clean(m.body || m.text || m.snippet || "", 8000),
      receivedAt: m.receivedAt || m.date || null,
      // SPF/DKIM pass alone is not alignment with the displayed sender.
      verifiedSender: m.dmarcPass === true || m.verifiedSender === true
    }))
    .filter(m => m.messageId && m.from);
}
