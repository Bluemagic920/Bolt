import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import {
  validateProductProfile, makeExpandedQueries, classifyOpportunity,
  categorizeBusinessEmail, parseRelAttributes
} from "../supabase/functions/bolt-api/growth-core.mjs";
import {
  INITIAL_ZEUS_ONE_SUBMISSIONS, PERMITTED_DIRECTORY_ADAPTERS, resolveDirectoryAdapter,
  detectSubmissionBlockers, submitWithAdapter, fetchMailboxMessages,
  buildManualInstructions, isPermittedSubmissionEndpoint
} from "../supabase/functions/bolt-api/growth-adapters.mjs";

const TEST_REGISTRY = Object.freeze({
  "permitted-dir.org": {
    adapterKey: "permitted_form_post",
    intakeRoute: "permitted_form",
    name: "Permitted Test Directory",
    allowedSubmitUrls: ["https://permitted-dir.org/submit"],
    requiresApproval: false,
    supportsAutomatedSubmit: true
  }
});
import { verifyBacklink } from "../supabase/functions/bolt-api/growth-verify.mjs";
import { createGrowth } from "../supabase/functions/bolt-api/growth.mjs";

const env = k => ({
  BOLT_GROWTH_PAID_ENABLED: "true",
  BOLT_GROWTH_VERIFY_ENABLED: "true",
  BRAVE_SEARCH_API_KEY: "test-search",
  ANTHROPIC_API_KEY: "test-ai"
}[k]);

function mockDb({ isOwner = true, enabled = true, mode = "autonomous" } = {}) {
  const state = {
    isOwner,
    settings: { user_id: "u1", enabled, mode, monthly_mills: 10000 },
    brand: { name: "Zeus One", url: "https://zeusone.profitharborai.com/", summary: "AI bookkeeping for small businesses" },
    site: { user_id: "u1", brand_id: "zeusone", website: "https://zeusone.profitharborai.com/", topic: "small business bookkeeping", competitor: "QuickBooks", scheduled: true, auto_drafts: false },
    products: new Map(),
    opportunities: new Map(),
    submissions: [],
    approvals: [],
    emailEvents: [],
    links: new Map(),
    logs: []
  };

  const sql = async (parts, ...vals) => {
    const q = parts.join("?").replace(/\s+/g, " ").trim();
    if (q.startsWith("select is_owner")) return [{ is_owner: state.isOwner }];
    if (q.startsWith("select data from public.bolt_docs")) {
      return [{ data: vals[1] === "otherbrand" ? { name: "Other Brand", url: "https://otherbrand.org/" } : state.brand }];
    }
    if (q.startsWith("select enabled")) return [state.settings];
    if (q.startsWith("select * from public.bolt_growth_sites")) {
      return [vals[1] === "otherbrand" ? { ...state.site, brand_id: "otherbrand", website: "https://otherbrand.org/" } : state.site];
    }
    if (q.startsWith("select search_mills,draft_mills,visibility_mills from public.bolt_growth_meter")) return [{ search_mills: 50, draft_mills: 20, visibility_mills: 20 }];
    if (q.startsWith("insert into public.bolt_growth_settings")) {
      state.settings = vals.length === 2
        ? { ...state.settings, enabled: false, mode: "manual", monthly_mills: vals[1] }
        : { ...state.settings, enabled: vals[1], mode: vals[2], monthly_mills: vals[3] };
      return [state.settings];
    }
    if (q.startsWith("insert into public.bolt_growth_products")) {
      const p = {
        user_id: vals[0], brand_id: vals[1], product_name: vals[2], website: vals[3],
        company_name: vals[4], short_description: vals[5], detailed_description: vals[6],
        features: JSON.parse(vals[7]), pricing_info: vals[8], trial_info: vals[9],
        target_customers: vals[10], categories: JSON.parse(vals[11]), keywords: JSON.parse(vals[12]),
        logo_url: vals[13], screenshot_urls: JSON.parse(vals[14]), contact_email: vals[15],
        contact_name: vals[16], competitors: JSON.parse(vals[17]), approved_content: JSON.parse(vals[18]),
        approved: vals[19], approved_at: vals[20]
      };
      state.products.set(`${vals[0]}:${vals[1]}`, p);
      return [p];
    }
    if (q.startsWith("update public.bolt_growth_products set approved=")) {
      const p = state.products.get(`${vals[2]}:${vals[3]}`);
      if (!p) return [];
      p.approved = vals[0];
      p.approved_at = vals[0] ? new Date().toISOString() : null;
      return [p];
    }
    if (q.startsWith("select approved from public.bolt_growth_products")) {
      const p = state.products.get(`${vals[0]}:${vals[1]}`);
      return p ? [{ approved: p.approved }] : [];
    }
    if (q.startsWith("select * from public.bolt_growth_opportunities where user_id=? and brand_id=? and source_url=?")) {
      const o = state.opportunities.get(vals[2]);
      return o ? [o] : [];
    }
    if (q.startsWith("select source_url,kind,title")) return [...state.opportunities.values()];
    if (q.startsWith("update public.bolt_growth_opportunities set status=")) {
      const o = state.opportunities.get(vals[3]);
      if (o) o.status = vals[0];
      return o ? [{ source_url: o.source_url }] : [];
    }
    if (q.startsWith("select id,status from public.bolt_growth_submissions where user_id=? and brand_id=?")) {
      return state.submissions.filter(s => s.user_id === vals[0] && s.brand_id === vals[1] && (s.directory_key === vals[2] || s.source_url === vals[3]));
    }
    if (q.startsWith("select id,directory_key,directory_name,source_url,status")) {
      return state.submissions.filter(s => s.user_id === vals[0] && s.brand_id === vals[1]);
    }
    if (q.startsWith("select q.*,o.fee_status,o.eligibility from public.bolt_growth_submissions q")) {
      const sub=state.submissions.find(x=>x.id===vals[0]&&x.user_id===vals[1]&&x.brand_id===vals[2]);
      if(!sub)return [];
      return [{...sub,...(state.opportunities.get(sub.source_url)?{fee_status:state.opportunities.get(sub.source_url).fee_status,eligibility:state.opportunities.get(sub.source_url).eligibility}:{})}];
    }
    if (q.startsWith("select * from public.bolt_growth_submissions where id=?")) {
      return state.submissions.filter(s => s.id === vals[0] && ["queued", "prepared"].includes(s.status));
    }
    if (q.startsWith("select * from public.bolt_growth_submissions where user_id=? and brand_id=? and status='queued'")) {
      return state.submissions.filter(s => s.user_id === vals[0] && s.brand_id === vals[1] && s.status === "queued" && !s.lease_id);
    }
    if (q.startsWith("select * from public.bolt_growth_submissions")) return state.submissions;
    if (q.startsWith("insert into public.bolt_growth_submissions")) {
      if (q.includes("on conflict (user_id,brand_id,directory_key) do nothing")) {
        const exists = state.submissions.some(s => s.user_id === vals[0] && s.brand_id === vals[1] && s.directory_key === vals[2]);
        if (exists) return [];
        const row = {
          id: `sub-${state.submissions.length + 1}`, user_id: vals[0], brand_id: vals[1],
          directory_key: vals[2], directory_name: vals[3], source_url: vals[4],
          intake_route: vals[5], adapter_key: vals[6], idempotency_key: vals[7],
          status: vals[8], receipt_id: vals[9], receipt_data: JSON.parse(vals[10]),
          attempt_count: 0, max_attempts: 3, updated_at: new Date().toISOString()
        };
        state.submissions.push(row);
        return [{ id: row.id }];
      }
      const row = {
        id: `sub-${state.submissions.length + 1}`, user_id: vals[0], brand_id: vals[1],
        directory_key: vals[2], directory_name: vals[3], source_url: vals[4],
        intake_route: vals[5], adapter_key: vals[6], idempotency_key: vals[7],
        status: vals[8], payload: JSON.parse(vals[9]), receipt_id: "", attempt_count: 0, max_attempts: 3,
        updated_at: new Date().toISOString()
      };
      state.submissions.push(row);
      return [row];
    }
    if (q.startsWith("update public.bolt_growth_submissions set lease_id=")) {
      const s = state.submissions.find(x => x.id === vals[1]);
      if (s) { s.lease_id = vals[0]; s.lease_until = new Date(Date.now() + 300000).toISOString(); }
      return s ? [s] : [];
    }
    if (q.startsWith("update public.bolt_growth_submissions set status='needs_approval'")) {
      const s = state.submissions.find(x => x.id === vals[2]);
      if (s) { s.status = "needs_approval"; s.lease_id = null; }
      return [];
    }
    if (q.startsWith("update public.bolt_growth_submissions set status='prepared'")) {
      const s = state.submissions.find(x => x.id === vals[1] && x.lease_id === vals[2]);
      if (!s) return [];
      s.status = "prepared"; s.payload = JSON.parse(vals[0]); s.lease_id = null;
      return [{ id: s.id }];
    }
    if (q.startsWith("update public.bolt_growth_submissions set status='rejected'")) {
      const s = state.submissions.find(x => x.id === vals[1]);
      if (s) { s.status = "rejected"; s.last_error = vals[0]; s.lease_id = null; }
      return [];
    }
    if (q.startsWith("update public.bolt_growth_submissions set status='published'")) {
      const s = state.submissions.find(x => x.id === vals[1]);
      if (s) { s.status = "published"; s.published_url = vals[0]; }
      return [];
    }
    if (q.startsWith("update public.bolt_growth_submissions set status='submitted'")) {
      const s = state.submissions.find(x => x.id === vals[2]);
      if (s) { s.status = "submitted"; s.receipt_id = vals[0]; }
      return [];
    }
    if (q.startsWith("update public.bolt_growth_submissions set status='paused'")) {
      for (const s of state.submissions) if (["queued", "prepared"].includes(s.status)) s.status = "paused";
      return [];
    }
    if (q.startsWith("update public.bolt_growth_submissions set status='awaiting_verification'")) {
      const s = state.submissions.find(x => x.id === vals[0]);
      if (s) { s.status = "awaiting_verification"; s.verification_status = "pending"; }
      return [];
    }
    if (q.startsWith("select * from public.bolt_growth_products")) {
      const p = state.products.get(`${vals[0]}:${vals[1]}`);
      return p ? [p] : [];
    }
    if (q.startsWith("update public.bolt_growth_submissions set status=?,updated_at=now()")) {
      const sub=state.submissions.find(x=>x.id===vals[1]&&x.user_id===vals[2]&&x.brand_id===vals[3]);if(sub)sub.status=vals[0];return [];
    }
    if (q.startsWith("update public.bolt_growth_submissions set status=")) {
      if (q.includes("where id=? and user_id=?")) {
        const s = state.submissions.find(x => x.id === vals[4] && x.user_id === vals[5]);
        if (s) { s.status = vals[0]; s.published_url = vals[1]; }
        return s ? [{ id: s.id }] : [];
      }
      const s = state.submissions.find(x => x.id === vals[6] && x.lease_id === vals[7]);
      if (!s) return [];
      s.status = vals[0]; s.payload = JSON.parse(vals[1]); s.receipt_id = vals[2];
      s.receipt_data = JSON.parse(vals[3]); s.published_url = vals[4]; s.lease_id = null;
      return [{ id: s.id }];
    }
    if (q.startsWith("insert into public.bolt_growth_approvals")) {
      const isUncertainLiteral = q.includes("'uncertain_submission'");
      const a = isUncertainLiteral
        ? {
          id: `appr-${state.approvals.length + 1}`, user_id: vals[0], brand_id: vals[1],
          submission_id: vals[2], category: "uncertain_submission", title: vals[3], description: vals[4],
          destination: vals[5], source_url: vals[6], processing_mode: "manual",
          estimated_cost_mills: 0, status: "pending", created_at: new Date().toISOString()
        }
        : {
          id: `appr-${state.approvals.length + 1}`, user_id: vals[0], brand_id: vals[1],
          submission_id: vals[2], category: vals[3], title: vals[4], description: vals[5],
          destination: vals[6], source_url: vals[7], processing_mode: vals[8],
          estimated_cost_mills: vals[9] || 0, status: "pending", created_at: new Date().toISOString()
        };
      state.approvals.push(a);
      return [a];
    }
    if (q.startsWith("select * from public.bolt_growth_approvals where id=?")) {
      return state.approvals.filter(a => a.id === vals[0] && a.user_id === vals[1] && a.brand_id === vals[2]);
    }
    if (q.startsWith("update public.bolt_growth_approvals set status=")) {
      const a = state.approvals.find(x => x.id === vals[2]);
      if (a) { a.status = vals[0]; a.resolution_note = vals[1]; a.resolved_at = new Date().toISOString(); }
      return [];
    }
    if (q.startsWith("select * from public.bolt_growth_approvals")) return state.approvals;
    if (q.startsWith("select id from public.bolt_growth_email_events")) {
      return state.emailEvents.filter(e => e.user_id === vals[0] && e.message_id === vals[1]);
    }
    if (q.startsWith("insert into public.bolt_growth_email_events")) {
      const ev = {
        id: `em-${state.emailEvents.length + 1}`, user_id: vals[0], brand_id: vals[1],
        submission_id: vals[2], message_id: vals[3], sender_email: vals[4], recipient_email: vals[5],
        subject: vals[6], category: vals[7], extracted_url: vals[8], snippet: vals[9], received_at: vals[10]
      };
      state.emailEvents.push(ev);
      return [ev];
    }
    if (q.startsWith("select * from public.bolt_growth_email_events")) return state.emailEvents;
    if (q.startsWith("insert into public.bolt_growth_links")) {
      if (!state.links.has(vals[2])) state.links.set(vals[2], { source_url: vals[2], status: "unverified", publishing_domain: vals[3] || "" });
      return [];
    }
    if (q.startsWith("select source_url,status")) return [...state.links.values()];
    if (q.startsWith("insert into public.bolt_growth_activity_logs")) {
      state.logs.push({ event_type: vals[3], summary: vals[4] });
      return [];
    }
    if (q.startsWith("select * from public.bolt_growth_activity_logs")) return state.logs;
    return [];
  };
  sql.json = v => JSON.stringify(v);
  sql.begin = fn => fn(sql);
  return { sql, state };
}

test("Product Library validates fields, rejects unsafe URLs, and gates submission approval", async () => {
  assert.throws(() => validateProductProfile({ product_name: "", website: "https://zeusone.profitharborai.com" }));
  assert.throws(() => validateProductProfile({ product_name: "Zeus One", website: "http://zeusone.profitharborai.com" }));
  assert.throws(() => validateProductProfile({ product_name: "Zeus One", website: "https://zeusone.profitharborai.com", contact_email: "bad-email" }));
  const valid = validateProductProfile({
    product_name: "Zeus One",
    website: "https://zeusone.profitharborai.com/",
    short_description: "AI bookkeeping and invoicing for small businesses.",
    features: ["Automated bookkeeping", "Invoicing"],
    pricing_info: "Free 14-day trial, $29/mo",
    categories: ["Accounting", "Bookkeeping"]
  });
  assert.equal(valid.company_name, "ProfitHarbor AI LLC");
  assert.equal(valid.contact_email, "support@profitharborai.com");

  const { sql, state } = mockDb();
  const g = createGrowth(sql, env);
  const saved = await g.handle("u1", { action: "growth_product_save", brandId: "zeusone", product: valid, approved: false });
  assert.equal(saved.approved, false);
  assert.equal(detectSubmissionBlockers({ source_url: "https://b2breviewlab.com/" }, saved).approvalCategory, "missing_product_info");
  const approved = await g.handle("u1", { action: "growth_product_approve", brandId: "zeusone", approved: true });
  assert.equal(approved.approved, true);
  assert.equal(state.products.get("u1:zeusone").approved, true);
});

test("Opportunity qualification rejects link farms, off-topic names, paid listings, and duplicates", () => {
  const queries = makeExpandedQueries({ website: "https://zeusone.profitharborai.com/", topic: "small business bookkeeping", competitor: "QuickBooks" }, { name: "Zeus One", categories: ["Accounting"] });
  assert.ok(queries.some(q => q.kind === "marketplace"));
  assert.ok(queries.some(q => q.kind === "launch_platform"));
  assert.ok(queries.some(q => q.kind === "partnership"));

  const prod = { keywords: ["accounting", "bookkeeping"], categories: ["Software"] };
  assert.equal(classifyOpportunity({ url: "https://spam.example.org/pbn", title: "Buy backlinks cheap", snippet: "dofollow links for sale" }, prod).intakeRoute, "blocked");
  assert.equal(classifyOpportunity({ url: "https://games.example.org/zeus", title: "Zeus slot casino", snippet: "Greek god mythology game" }, prod).eligibility, "ineligible");
  const paid = classifyOpportunity({ url: "https://sf.example.org/submit", title: "Software Directory", snippet: "Submit your software ($19 listing fee)" }, prod);
  assert.equal(paid.feeStatus, "paid");
  assert.equal(paid.intakeRoute, "paid_rejected");
  const good = classifyOpportunity({ url: "https://accountingdir.org/submit", title: "Free Accounting Software Directory", snippet: "Submit your bookkeeping tool for free" }, prod);
  assert.equal(good.feeStatus, "free");
  assert.equal(good.eligibility, "eligible");
  const dup = classifyOpportunity({ url: "https://accountingdir.org/other", title: "Accounting Directory", snippet: "Free listing" }, prod, new Set(["accountingdir.org"]));
  assert.equal(dup.isDuplicate, true);
  assert.equal(dup.eligibility, "ineligible");
});

test("Submission adapters handle permitted API receipt, CAPTCHA/fee blockers, and retries safely", async () => {
  // Production B2B Review Lab automatic submission is disabled until verified
  assert.equal(PERMITTED_DIRECTORY_ADAPTERS["b2breviewlab.com"].supportsAutomatedSubmit, false);
  assert.equal(isPermittedSubmissionEndpoint("permitted-dir.org", "https://permitted-dir.org/submit", TEST_REGISTRY), true);
  assert.equal(isPermittedSubmissionEndpoint("permitted-dir.org", "https://permitted-dir.org/submit/extra", TEST_REGISTRY), false);

  const prod = validateProductProfile({ product_name: "Zeus One", website: "https://zeusone.profitharborai.com", short_description: "Bookkeeping" });
  const adapter = resolveDirectoryAdapter("https://permitted-dir.org/submit", {}, TEST_REGISTRY);
  assert.equal(adapter.supportsAutomatedSubmit, true);

  const publicResolve = async () => ["93.184.216.34"];
  const okRes = await submitWithAdapter(adapter, {
    product: prod, opportunity: { source_url: "https://permitted-dir.org/submit" }, idempotencyKey: "k1",
    resolve: publicResolve, registry: TEST_REGISTRY,
    fetcher: async (_url, opts) => {
      assert.equal(opts.redirect, "error");
      assert.equal(opts.headers["Idempotency-Key"], "k1");
      return Response.json({ receiptId: "rcpt-900", status: "acknowledged" });
    }
  });
  assert.equal(okRes.outcome, "submitted");
  assert.equal(okRes.status, "acknowledged");
  assert.equal(okRes.receiptId, "rcpt-900");

  const captchaRes = await submitWithAdapter(adapter, {
    product: prod, opportunity: { source_url: "https://permitted-dir.org/submit" }, idempotencyKey: "k2",
    resolve: publicResolve, registry: TEST_REGISTRY,
    fetcher: async () => new Response("Verify you are human (CAPTCHA)", { status: 403 })
  });
  assert.equal(captchaRes.outcome, "needs_approval");
  assert.equal(captchaRes.approvalNeeded.category, "captcha_challenge");

  const feeRes = await submitWithAdapter(adapter, {
    product: prod, opportunity: { source_url: "https://permitted-dir.org/submit" }, idempotencyKey: "k3",
    resolve: publicResolve, registry: TEST_REGISTRY,
    fetcher: async () => new Response("Payment required: $19 listing fee", { status: 402 })
  });
  assert.equal(feeRes.outcome, "needs_approval");
  assert.equal(feeRes.approvalNeeded.category, "listing_fee");
});

test("Zeus One seed preservation, duplicate prevention, approval resolution, email categorization, and emergency pause", async () => {
  const { sql, state } = mockDb();
  let fetchCalls = 0;
  const g = createGrowth(sql, env, {
    fetcher: async () => {
      fetchCalls++;
      return Response.json({ receiptId: "live-rcpt-1", status: "acknowledged" });
    }
  });

  // 1) Non-owner isolation
  state.isOwner = false;
  await assert.rejects(() => g.handle("u1", { action: "growth_seed_zeus_one", brandId: "zeusone" }), /owner-only/);
  state.isOwner = true;

  // 2) Seed existing Zeus One records idempotently
  const seed1 = await g.handle("u1", { action: "growth_seed_zeus_one", brandId: "zeusone" });
  assert.equal(seed1.inserted, 3);
  const seed2 = await g.handle("u1", { action: "growth_seed_zeus_one", brandId: "zeusone" });
  assert.equal(seed2.inserted, 0);
  assert.equal(INITIAL_ZEUS_ONE_SUBMISSIONS.length, 3);

  // 3) Approve product profile
  await g.handle("u1", {
    action: "growth_product_save", brandId: "zeusone", approved: true,
    product: { product_name: "Zeus One", website: "https://zeusone.profitharborai.com", short_description: "AI bookkeeping" }
  });

  // 4) Queue paid opportunity -> enters Approval Center without halting other submissions
  state.opportunities.set("https://paid-dir.org/submit", {
    source_url: "https://paid-dir.org/submit", title: "Paid Dir", fee_status: "paid", fee_evidence: "$19 fee", intake_route: "paid_rejected"
  });
  const blockedSub = await g.handle("u1", { action: "growth_queue_submission", brandId: "zeusone", sourceUrl: "https://paid-dir.org/submit" });
  assert.equal(blockedSub.status, "needs_approval");
  assert.equal(state.approvals.length, 1);
  assert.equal(state.approvals[0].category, "listing_fee");

  // Duplicate queueing is rejected
  await assert.rejects(() => g.handle("u1", { action: "growth_queue_submission", brandId: "zeusone", sourceUrl: "https://paid-dir.org/submit" }), /already has a submission/);

  // 5) Untrusted pasted email monitor stays review-only and never auto-enrolls links
  const emailRes = await g.handle("u1", {
    action: "growth_email_ingest", brandId: "zeusone",
    emails: [
      { messageId: "m1", from: "editor@b2breviewlab.com", subject: "Zeus One listing is now live", body: "View your listing at https://b2breviewlab.com/zeus-one" },
      { messageId: "m1", from: "editor@b2breviewlab.com", subject: "Duplicate", body: "Ignored" }
    ]
  });
  assert.equal(emailRes.processed, 1);
  assert.equal(state.links.has("https://b2breviewlab.com/zeus-one"), false);
  assert.ok(state.approvals.some(a => a.category === "uncertain_submission"));
  assert.equal(categorizeBusinessEmail({ subject: "Please verify your email", body: "Click to verify" }).category, "verification_request");

  // 6) Emergency pause halts growth and queued submissions
  await g.handle("u1", { action: "growth_emergency_pause", brandId: "zeusone" });
  assert.equal(state.settings.enabled, false);
  assert.equal(fetchCalls, 0);
});

test("Backlink verification records HTTP status and rel attributes accurately", async () => {
  assert.equal(parseRelAttributes("nofollow sponsored"), "nofollow sponsored");
  assert.equal(parseRelAttributes(""), "follow");
  const read = async u => u.endsWith("/robots.txt")
    ? { status: 404, type: "text/plain", body: "" }
    : { status: 200, type: "text/html", body: "<html><body><a href='https://zeusone.profitharborai.com/' rel='ugc'>Zeus One</a></body></html>" };
  const verified = await verifyBacklink("https://publisher.org/zeus-one", "https://zeusone.profitharborai.com/", {
    read,
    parse: () => ({ childNodes: [{ tagName: "a", attrs: [{ name: "href", value: "https://zeusone.profitharborai.com/" }, { name: "rel", value: "ugc" }], childNodes: [{ nodeName: "#text", value: "Zeus One" }] }] })
  });
  assert.equal(verified.status, "verified");
  assert.equal(verified.evidence.httpStatus, 200);
  assert.equal(verified.evidence.relAttributes, "ugc");
});

test("Growth UI renders Product Library, Approval Center, Queue, Filters, Email Monitor, and escapes XSS", async () => {
  const code = readFileSync(new URL("../tools/growth.js", import.meta.url), "utf8");
  let html = "";
  const nodes = new Map();
  const app = {
    set innerHTML(v) {
      html = v; nodes.clear();
      for (const m of v.matchAll(/<[^>]+\bid="([^"]+)"[^>]*>/g)) {
        nodes.set("#" + m[1], { disabled: false, checked: false, value: "", onclick: null });
      }
    },
    get innerHTML() { return html; },
    querySelector(s) { return nodes.get(s) || null; },
    querySelectorAll() { return []; }
  };
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const context = vm.createContext({
    URL, Date, Number, Math, Array, Object, String, JSON, console, esc, S: { view: "growth" },
    brand: () => ({ id: "zeusone", name: "Zeus One", keywords: ["bookkeeping"] }),
    isWeb: () => true,
    BOLT: {
      me: () => ({ owner: true }),
      api: async () => ({
        brand: { name: "Zeus One", website: "https://zeusone.profitharborai.com/" },
        site: { topic: "bookkeeping", scheduled: false },
        settings: { enabled: true, mode: "autonomous", monthly_mills: 10000 },
        meter: { search_mills: 50, draft_mills: 20, visibility_mills: 20 },
        limits: { search: 3000, draft: 4000, visibility: 3000, total: 10000 },
        providers: { enabled: true, search: true, ai: true, verification: true },
        opportunities: [], links: [], drafts: [], runs: [],
        product: { product_name: "Zeus One", approved: true, features: ["Bookkeeping"], categories: ["Accounting"], keywords: ["Invoicing"] },
        submissions: [{ directory_name: "B2B Review Lab", directory_key: "b2breviewlab.com", source_url: "https://b2breviewlab.com/", status: "acknowledged", intake_route: "permitted_form", attempt_count: 1, max_attempts: 3 }],
        approvals: [{ id: "a1", title: "<script>xss()</script>", category: "listing_fee", status: "pending", description: "Fee", destination: "paid.org", processing_mode: "manual", estimated_cost_mills: 0 }],
        emailEvents: [], activityLogs: [], metrics: { discovered: 1, eligible: 1, prepared: 0, submitted: 1, pendingApprovals: 1, published: 0, verified: 0, lost: 0, rejected: 0 }
      })
    },
    mascot: () => "", toast: () => {}, copy: () => {}, slug: s => s, go: () => {}, window: { confirm: () => true }
  });
  vm.runInContext(code + "\nthis.show=viewGrowth;", context);
  await context.show(app);
  assert.match(html, /Product Information Library/);
  assert.match(html, /Approval Center/);
  assert.match(html, /Submission Queue/);
  assert.match(html, /Emergency pause/);
  assert.match(html, /Business email monitor/);
  assert.ok(!html.includes("<script>xss()</script>"));
  assert.ok(html.includes("&lt;script&gt;xss()&lt;/script&gt;"));
});

test("Audit regression: unpermitted endpoints & SSRF private/metadata DNS are blocked before fetch", async () => {
  const { sql, state } = mockDb();
  const g = createGrowth(sql, env);
  await g.handle("u1", {
    action: "growth_product_save", brandId: "zeusone", approved: true,
    product: { product_name: "Zeus One", website: "https://zeusone.profitharborai.com", short_description: "AI bookkeeping" }
  });
  state.opportunities.set("https://arbitrary-dir.org/submit", {
    source_url: "https://arbitrary-dir.org/submit", title: "Arbitrary Dir", fee_status: "free", intake_route: "manual", eligibility: "eligible"
  });
  await assert.rejects(
    () => g.handle("u1", {
      action: "growth_queue_submission", brandId: "zeusone",
      sourceUrl: "https://arbitrary-dir.org/submit",
      adapterEndpoint: "https://169.254.169.254/latest/meta-data"
    }),
    /not on the permitted directory allowlist/
  );

  const prod = validateProductProfile({ product_name: "Zeus One", website: "https://zeusone.profitharborai.com", short_description: "Bookkeeping" });
  const adapter = resolveDirectoryAdapter("https://permitted-dir.org/submit", {}, TEST_REGISTRY);
  let fetched = 0;
  for (const badIps of [["127.0.0.1"], ["169.254.169.254"], ["10.0.0.5"], ["192.168.1.10"], []]) {
    await assert.rejects(
      () => submitWithAdapter(adapter, {
        product: prod, opportunity: { source_url: "https://permitted-dir.org/submit" }, idempotencyKey: "ssrf",
        resolve: async () => badIps, registry: TEST_REGISTRY,
        fetcher: async () => { fetched++; return Response.json({ receiptId: "never" }); }
      }),
      /SSRF|non-public|unresolved/
    );
  }
  assert.equal(fetched, 0);

  // DNS-pinned HTTPS path (without custom fetcher) connects to resolved IPv4 with original Host & SNI
  let pinnedTarget = null;
  await submitWithAdapter(adapter, {
    product: prod, opportunity: { source_url: "https://permitted-dir.org/submit" }, idempotencyKey: "pin-1",
    resolve: async () => ["93.184.216.34"], registry: TEST_REGISTRY,
    https: (opts, cb) => {
      pinnedTarget = { hostname: opts.hostname, servername: opts.servername, hostHeader: opts.headers.Host };
      const handlers = {};
      return {
        once() {},
        write() {},
        destroy() {},
        end() {
          const res = {
            statusCode: 200,
            complete: true,
            on(ev, fn) { handlers[ev] = fn; },
            once(ev, fn) { handlers[ev] = fn; }
          };
          cb(res);
          handlers.data(Buffer.from(JSON.stringify({ receiptId: "pinned-rcpt-1", status: "acknowledged" })));
          handlers.end();
        }
      };
    }
  });
  assert.deepEqual(pinnedTarget, { hostname: "93.184.216.34", servername: "permitted-dir.org", hostHeader: "permitted-dir.org" });
});

test("Audit regression: reject negative JSON with ID, negative HTML, generic editorial review, and uncertain POST retries", async () => {
  const prod = validateProductProfile({ product_name: "Zeus One", website: "https://zeusone.profitharborai.com", short_description: "Bookkeeping" });
  const adapter = resolveDirectoryAdapter("https://permitted-dir.org/submit", {}, TEST_REGISTRY);
  const pubResolve = async () => ["93.184.216.34"];

  // Negative JSON containing an ID must be rejected
  const negJson = await submitWithAdapter(adapter, {
    product: prod, opportunity: { source_url: "https://permitted-dir.org/submit" }, idempotencyKey: "neg-json",
    resolve: pubResolve, registry: TEST_REGISTRY,
    fetcher: async () => Response.json({ ok: false, id: "err-999", message: "Submission rejected" }, { status: 200 })
  });
  assert.equal(negJson.outcome, "rejected");

  // Negative HTML message must be rejected
  const negHtml = await submitWithAdapter(adapter, {
    product: prod, opportunity: { source_url: "https://permitted-dir.org/submit" }, idempotencyKey: "neg-html",
    resolve: pubResolve, registry: TEST_REGISTRY,
    fetcher: async () => new Response("<html><body>Submission failed: required field missing</body></html>", { status: 200 })
  });
  assert.equal(negHtml.outcome, "rejected");

  // Generic "editorial review" HTML without receipt ID must enter Approval Center (never fabricate confirmed-*)
  const genericEditorial = await submitWithAdapter(adapter, {
    product: prod, opportunity: { source_url: "https://permitted-dir.org/submit" }, idempotencyKey: "gen-ed",
    resolve: pubResolve, registry: TEST_REGISTRY,
    fetcher: async () => new Response("<html><body>All listings undergo editorial review</body></html>", { status: 200 })
  });
  assert.equal(genericEditorial.outcome, "needs_approval");
  assert.equal(genericEditorial.approvalNeeded.category, "uncertain_submission");

  // HTTP 500 after POST -> uncertain_delivery (never blindly retry POST)
  const post500 = await submitWithAdapter(adapter, {
    product: prod, opportunity: { source_url: "https://permitted-dir.org/submit" }, idempotencyKey: "post-500",
    resolve: pubResolve, registry: TEST_REGISTRY,
    fetcher: async () => new Response("Server Error", { status: 500 })
  });
  assert.equal(post500.outcome, "uncertain");
  assert.equal(post500.status, "uncertain_delivery");

  // buildManualInstructions with missing product / undefined categories does not crash
  const safeInst = buildManualInstructions(adapter, undefined, { source_url: "https://permitted-dir.org/submit" });
  assert.equal(safeInst.fields.categories, "");
  assert.ok(safeInst.steps.length >= 3);
});

test("Audit regression: product approval, retry cap, mid-flight emergency pause, and Zeus One seed restriction", async () => {
  const { sql, state } = mockDb();
  const envAuto = k => k === "BOLT_GROWTH_AUTO_SUBMIT_ENABLED" ? "true" : env(k);
  const g = createGrowth(sql, envAuto, {
    resolve: async () => ["93.184.216.34"],
    registry: TEST_REGISTRY,
    fetcher: async () => {
      state.settings.enabled = false;
      return Response.json({ receiptId: "late-rcpt", status: "acknowledged" });
    }
  });
  // Seed restricted to Zeus One only
  await assert.rejects(() => g.handle("u1", { action: "growth_seed_zeus_one", brandId: "otherbrand" }), /only be seeded for the Zeus One/);

  await g.handle("u1", {
    action: "growth_product_save", brandId: "zeusone", approved: false,
    product: { product_name: "Zeus One", website: "https://zeusone.profitharborai.com", short_description: "AI bookkeeping" }
  });
  await assert.rejects(
    () => g.handle("u1", { action: "growth_process_queue", brandId: "zeusone" }),
    /Product profile must be approved/
  );
  await g.handle("u1", { action: "growth_product_approve", brandId: "zeusone", approved: true });
  state.opportunities.set("https://permitted-dir.org/submit", {
    source_url: "https://permitted-dir.org/submit", title: "Permitted Dir", fee_status: "free", intake_route: "permitted_form", eligibility: "eligible"
  });
  const sub = await g.handle("u1", { action: "growth_queue_submission", brandId: "zeusone", sourceUrl: "https://permitted-dir.org/submit" });
  const proc = await g.handle("u1", { action: "growth_process_queue", brandId: "zeusone", submissionId: sub.id });
  assert.equal(proc.state, "paused");
  assert.equal(state.submissions.find(x => x.id === sub.id).receipt_id, "");
});

test("Audit regression: untrusted pasted emails stay review-only, tokens stripped, backlink verified before published, and scheduler polls mailbox", async () => {
  const cat = categorizeBusinessEmail({
    messageId: "tok-1", from: "verify@b2breviewlab.com", to: "support@profitharborai.com",
    subject: "Confirm your listing",
    body: "Click https://b2breviewlab.com/verify?token=SECRET123&ref=ok or enter verification code: 998877"
  });
  assert.ok(!cat.extracted_url.includes("SECRET123"));
  assert.ok(!cat.snippet.includes("998877"));

  const { sql, state } = mockDb();
  const envWithMail = k => ({
    ...env(k),
    BOLT_MAILBOX_API_URL: "https://mail-api.profitharborai.com/inbox",
    BOLT_MAILBOX_READ_TOKEN: "ro-tok"
  })[k];
  const g = createGrowth(sql, envWithMail, {
    resolve: async () => ["93.184.216.34"],
    fetcher: async (_url, opts) => {
      assert.equal(opts.method, "GET");
      return Response.json({
        messages: [{
          id: "verified-pub-1",
          from: "editor@b2breviewlab.com",
          to: "support@profitharborai.com",
          subject: "Your Zeus One listing is live",
          body: "Published at https://b2breviewlab.com/zeus-one",
          dmarcPass: true
        }]
      });
    },
    verify: async () => ({ status: "not_found", evidence: { httpStatus: 200, reason: "No anchor yet" } })
  });
  await g.handle("u1", { action: "growth_seed_zeus_one", brandId: "zeusone" });
  const initialStatus = state.submissions[0].status;

  // Untrusted pasted email must NOT mutate submission status automatically
  await g.handle("u1", {
    action: "growth_email_ingest", brandId: "zeusone",
    emails: [{
      messageId: "pasted-1", from: "editor@b2breviewlab.com", to: "support@profitharborai.com",
      subject: "Zeus One listing is live", body: "View at https://b2breviewlab.com/zeus-one"
    }]
  });
  assert.equal(state.submissions[0].status, initialStatus);

  // Verified read-only mailbox poll enrolls link, runs verifyBacklink, and refuses 'published' when anchor is not_found
  await g.handle("u1", { action: "growth_email_poll", brandId: "zeusone" });
  assert.equal(state.links.has("https://b2breviewlab.com/zeus-one"), true);
  assert.notEqual(state.submissions[0].status, "published");
});

test("Audit regression: actual createGrowth concurrent lease protection & interrupted lease abort", async () => {
  const { sql, state } = mockDb();
  let callCount = 0;
  let releaseFirst;
  const firstInFlight = new Promise(r => { releaseFirst = r; });

  const envAuto = k => k === "BOLT_GROWTH_AUTO_SUBMIT_ENABLED" ? "true" : env(k);
  const g = createGrowth(sql, envAuto, {
    resolve: async () => ["93.184.216.34"],
    registry: TEST_REGISTRY,
    fetcher: async () => {
      callCount++;
      if (callCount === 1) await firstInFlight;
      return Response.json({ receiptId: "conc-rcpt-1", status: "acknowledged" });
    }
  });
  await g.handle("u1", {
    action: "growth_product_save", brandId: "zeusone", approved: true,
    product: { product_name: "Zeus One", website: "https://zeusone.profitharborai.com", short_description: "AI bookkeeping" }
  });
  state.opportunities.set("https://permitted-dir.org/submit", {
    source_url: "https://permitted-dir.org/submit", title: "Permitted Dir", fee_status: "free", intake_route: "permitted_form", eligibility: "eligible"
  });
  const sub = await g.handle("u1", { action: "growth_queue_submission", brandId: "zeusone", sourceUrl: "https://permitted-dir.org/submit" });

  // Start worker 1 and wait until it holds the lease; worker 2 must get idle (skip locked)
  const p1 = g.handle("u1", { action: "growth_process_queue", brandId: "zeusone" });
  await new Promise(r => setTimeout(r, 10));
  const p2 = await g.handle("u1", { action: "growth_process_queue", brandId: "zeusone" });
  assert.equal(p2.state, "idle");

  // Simulate lease stolen before worker 1 commits -> worker 1 returns lease_lost without writing receipt
  state.submissions[0].lease_id = "stolen-lease";
  releaseFirst();
  const r1 = await p1;
  assert.equal(r1.state, "lease_lost");
  assert.equal(state.submissions.find(x => x.id === sub.id).receipt_id, "");
});

test("Zeus One pilot final requirements: brand restriction, no invented receipts, verify-before-published, disabled auto-submit & mailbox auto, and missing sender-auth untrusted", async () => {
  // 1) Historical Zeus One records have NO invented receipt IDs
  for (const rec of INITIAL_ZEUS_ONE_SUBMISSIONS) {
    assert.equal(rec.receipt_id, "");
    assert.equal(rec.receipt_data.evidenceSource, "production_pilot_2026_12_30");
    assert.equal(rec.receipt_data.verified, false);
  }

  // 2) Missing sender-auth metadata in fetchMailboxMessages is treated as untrusted (verifiedSender: false)
  const rawMsgs = await fetchMailboxMessages({
    mailboxUrl: "https://mail-api.profitharborai.com/inbox",
    readToken: "ro-tok",
    resolve: async () => ["93.184.216.34"],
    fetcher: async () => Response.json({
      messages: [{ id: "no-auth-1", from: "editor@b2breviewlab.com", to: "support@profitharborai.com", subject: "Listing live", body: "https://b2breviewlab.com/zeus-one" }]
    })
  });
  assert.equal(rawMsgs[0].verifiedSender, false);

  // 3) Non-Zeus-One brand cannot enable autonomous scheduling or queue processing
  const { sql, state } = mockDb();
  let autoPostCalls = 0;
  const gPilot = createGrowth(sql, env, {
    resolve: async () => ["93.184.216.34"],
    registry: TEST_REGISTRY,
    fetcher: async () => { autoPostCalls++; return Response.json({ receiptId: "x" }); },
    verify: async () => ({ status: "not_found", evidence: { httpStatus: 200, reason: "No anchor yet" } })
  });
  await assert.rejects(
    () => gPilot.handle("u1", { action: "growth_site", brandId: "otherbrand", topic: "crm software", scheduled: true, confirm: true }),
    /restricted to the Zeus One pilot/
  );

  // 4) With BOLT_GROWTH_AUTO_SUBMIT_ENABLED unset/false, processDueSubmission prepares manual application only (0 outbound POSTs)
  await gPilot.handle("u1", {
    action: "growth_product_save", brandId: "zeusone", approved: true,
    product: { product_name: "Zeus One", website: "https://zeusone.profitharborai.com", short_description: "AI bookkeeping" }
  });
  state.opportunities.set("https://permitted-dir.org/submit", {
    source_url: "https://permitted-dir.org/submit", title: "Permitted Dir", fee_status: "free", intake_route: "permitted_form", eligibility: "eligible"
  });
  const sub = await gPilot.handle("u1", { action: "growth_queue_submission", brandId: "zeusone", sourceUrl: "https://permitted-dir.org/submit" });
  const proc = await gPilot.handle("u1", { action: "growth_process_queue", brandId: "zeusone", submissionId: sub.id });
  assert.equal(proc.state, "prepared");
  assert.equal(autoPostCalls, 0);

  // 5) Manually recorded publishedUrl stays 'editorial_review' until verifyBacklink confirms the anchor
  const apprId = state.approvals[0].id;
  await gPilot.handle("u1", {
    action: "growth_approval_resolve", brandId: "zeusone", approvalId: apprId,
    decision: "resolved", publishedUrl: "https://permitted-dir.org/zeus-one"
  });
  assert.equal(state.submissions[0].status, "editorial_review");
  assert.equal(state.links.get("https://permitted-dir.org/zeus-one").status, "unverified");

  // 6) SQL migration 005 contains RLS, REVOKE, and uncertain_delivery
  const sql005 = readFileSync(new URL("../supabase/migrations/005_backlink_acquisition.sql", import.meta.url), "utf8");
  assert.match(sql005, /enable row level security/i);
  assert.match(sql005, /revoke all on/i);
  assert.match(sql005, /'uncertain_delivery'/);
});

test("Approval-only actions preserve existing receipt, fee hold and manual prepared state; no repeated external submissions",async()=>{
  const {sql,state}=mockDb();
  const g=createGrowth(sql,env,{fetcher:async()=>{assert.fail("Approval-only action must never send a request");}});
  const add=(id,key,status,extra,category,fee,eligible,cost=0)=>{
    const source="https://"+key+"/submit";
    state.submissions.push({id,user_id:"u1",brand_id:"zeusone",directory_key:key,source_url:source,status,payload:{productName:"Zeus One"},receipt_id:"",...extra});
    state.opportunities.set(source,{source_url:source,fee_status:fee,eligibility:eligible});
    state.approvals.push({id:"ap-"+id,user_id:"u1",brand_id:"zeusone",submission_id:id,category,processing_mode:"manual",status:"pending",estimated_cost_mills:cost,title:"Review"});
  };
  add("step","ynteractive.com","awaiting_verification",{receipt_id:"382",verification_status:"pending"},"account_verification","free","ineligible");
  add("fee","b2breviewlab.com","needs_approval",{},"listing_fee","paid","ineligible");
  add("priced","paid.example.org","needs_approval",{},"listing_fee","paid","ineligible",9900);
  add("manual","crozdesk.com","prepared",{},"external_publishing","free","eligible");
  add("uncertain","other.example.org","uncertain_delivery",{},"uncertain_submission","free","eligible");
  for(const id of ["step","fee","manual","uncertain"]){
    const r=await g.handle("u1",{action:"growth_approval_resolve",brandId:"zeusone",approvalId:"ap-"+id,decision:"approved"});
    assert.equal(r.submissionStatus,state.submissions.find(x=>x.id===id).status);
  }
  assert.equal(state.submissions.find(x=>x.id==="step").status,"awaiting_verification");
  assert.equal(state.submissions.find(x=>x.id==="step").receipt_id,"382");
  assert.equal(state.submissions.find(x=>x.id==="fee").status,"needs_approval");
  assert.equal(state.submissions.find(x=>x.id==="manual").status,"prepared");
  assert.equal(state.submissions.find(x=>x.id==="uncertain").status,"uncertain_delivery");
  await assert.rejects(()=>g.handle("u1",{action:"growth_approval_resolve",brandId:"zeusone",approvalId:"ap-priced",decision:"approved"}),/paid listing remains on hold/);
  assert.equal(state.approvals.find(x=>x.id==="ap-priced").status,"pending");
  await g.handle("u1",{action:"growth_approval_resolve",brandId:"zeusone",approvalId:"ap-manual",decision:"resolved",markSubmitted:true,receiptId:"genuine-receipt-1"});
  assert.equal(state.submissions.find(x=>x.id==="manual").status,"submitted");
  assert.equal(state.submissions.find(x=>x.id==="manual").receipt_id,"genuine-receipt-1");
});
