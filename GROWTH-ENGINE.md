# Bolt Growth Center — owner pilot

## Scope

The web app's Growth tab is visible only to the owner account. The API independently verifies owner status and scopes every operation by authenticated user and saved brand. This is a cloud pilot for all of the owner's existing brands. It does not change customer billing or existing SEO, marketing, blog or email workflows.

- Discover potential software directories, editorial opportunities, competitor-review pages and unlinked brand mentions through Brave Search. Each card is a search result with its actual source, query, discovery date and owner-recorded workflow state, not a proven backlink or a guaranteed submission opportunity.
- Save a brand's unbranded search topic and optional competitor. Five searches per scan; a six-hour per-site lease prevents repeated paid scans. In autonomous mode opt in each brand for weekly discovery. The existing authenticated hourly Bolt cron schedules a background check, one due site OR one due enrolled link at a time, in due-date order. Crashes hold a lease and delayed retry; partial/error states never count as a successful result. No new paid cron or machine required.
- Optional autonomous review-only drafts: at most one article and one editorial/directory pitch per brand in a rolling seven-day window, within the draft budget. Existing Blog Studio handles separately approved publishing. No automatic publishing, directory submission, cold outreach, account creation, fake review, purchased link or bulk link creation. The user may copy a pitch or open a publisher's actual page and record contacting/submitting it. Resend prohibits unsolicited outreach; this module cannot call the mail sender. Integration with a permitted directory API or opted-in outreach service needs an explicit adapter and owner approval.
- Track explicitly enrolled external HTTPS pages. The checker resolves only public IPv4, connects to that exact IP, validates TLS for the original host, refuses redirects, cookies/credentials, custom ports, private/mixed addresses and compressed/oversized responses; checks robots policy, uses parse5 and verifies a real anchor in static HTML. The checker is gated by a separate server switch until tested in the deployed runtime. Unknown/blocked/challenge pages are not "lost." Two consecutive complete negative checks after a previously verified link mark static loss. JS-rendered links, IPv6-only pages, redirects and protected sites may remain unavailable; unknown is not zero. Links are not purchased or created.
- Sample AI discoverability using a generic question, retrieved Brave results and the pinned Claude Haiku API model. The measured brand is not supplied to the model separately. A completed cited answer counts as a measured sample; exact brand mentions and matching numbered source citations are distinguished and persisted. This is not a neutral native ChatGPT/Gemini/Perplexity/Claude/Google AI Overviews test and citations are structural, not proof of factual accuracy or endorsement. Additional direct provider adapters are future work, as are broad backlink index data and independent authority metrics. No universal visibility score is asserted. The weekly history is in-app, not emailed.
- This release deliberately leaves legacy SEO deployment, existing AI-check and billing flows separate. The new feature cannot repair repositories or purchase services.

## Cost and safety

The shared maximum is **$10/UTC calendar month** across all enrolled brands of the owner: $3 research, $4 drafts, $3 AI samples. The owner can lower the ceiling or pause. The server switch also independently pauses growth. No paid invocation if the relevant key is absent, the account is disabled, the owner authorization fails, or the cap is exhausted.

Reservations use integer mills (1/1000 USD) and a PostgreSQL transaction that locks the account's settings and meter rows before recording a charge, then commits before contacting a provider. A failed/uncertain/crashed request keeps the reservation. No retries or refunds in the pilot; gross estimated usage can be higher than the provider invoice. Brave Search reserves 5 mills/request at published $5/1k; Claude Haiku 5.5 reserves 20 mills/request (bounded 12,000 UTF-8 prompt bytes, 900 sample/1,600 draft output tokens, no tools or retries, pricing from current vendor docs). A run reserves at most 45 mills for five searches and one sample, before optional drafts. The cap covers this module's estimated API requests, not other apps, taxes, provider price changes, or legacy Bolt calls. Confirm prices again and configure account-level provider spending controls before turning the server switch on. Existing Brave credits may be shared with other applications; never assume they are available. No provider call was made during development.

The seven new public-schema tables have RLS enabled, no client policies and privileges revoked from public, anon and authenticated. No keys in client state or repository. The server must keep existing JWT/session validation and cron authentication. The owner-only pilot prevents granting paid features to all customers unintentionally. The billing integration for customers is intentionally not included.

## Build and local verification

From repository root:

```sh
python3 tools/port.py
node --test tests/growth.test.mjs tests/growth-ui.test.mjs
node --check tools/growth.js
node --check supabase/functions/bolt-api/growth-core.mjs
node --check supabase/functions/bolt-api/growth-providers.mjs
node --check supabase/functions/bolt-api/growth-verify.mjs
node --check supabase/functions/bolt-api/growth.mjs
```

Extract and syntax-check every inline script in generated docs/app/index.html. The Node tests exercise policy and URL validation, provider requests with stubs, exact citation/mention logic, verified static-link state, mocked transactional concurrency, mocked complete discovery workflow and cooldown, UI markup/settings event wiring and authorization. No live PostgreSQL transaction, Deno/Edge bundling, full rendering/browser, or provider end-to-end was executed in the development environment. Initial deployment needs those tests before activation. The existing active bolt-api version was checked against the repository base and matched exactly; a future deployment must repeat the comparison to avoid overwriting out-of-band changes. Existing hourly cron was active on inspection.

## Deployment checklist — only with owner authorization after CI budget reset

1. Recheck main/branch diff and active Edge function source. Do not merge or redeploy if either diverged without review. Preserve export/rollback of old function and existing site. No GitHub workflow/Pages deploy while the owner has an Actions spending hold.
2. In a disposable/local Supabase instance apply `004_growth_engine.sql`; verify RLS, direct anon/authenticated denials, two concurrent DB clients exhausting a deliberately low cap, user isolation, cooldown, and rollback. Check actual Edge bundling/runtime with local or disposable testing, including Node HTTPS pinning and parse5, and full browser navigation through Growth to Blog Studio. Verify legacy login, Results, blog cron and email series still work.
3. Apply only the additive schema migration to the authorized existing Bolt project. Deploy bolt-api including its original index.ts and all four growth .mjs files. Keep existing self-authenticating JWT setting. Do not deploy the generated frontend before API readiness. Initially leave both **BOLT_GROWTH_PAID_ENABLED** and **BOLT_GROWTH_VERIFY_ENABLED** unset/false. Confirm old actions, cron, unauthorized Growth rejection and paused owner dashboard. No secrets need to be printed.
4. Publish the reviewed GitHub Pages app after the Actions hold. In Supabase Edge Function secrets, use the owner's existing approved Brave key as **BRAVE_SEARCH_API_KEY**, and existing **ANTHROPIC_API_KEY**. Do not use another project's key without authorization. Recheck model/rates against vendor documentation. Require explicit owner opt-in and provider cap confirmation before setting **BOLT_GROWTH_PAID_ENABLED=true**; enabling this switch by itself is not consent to run a brand. Both the switch and account opt-in must be on. Keep link verification off until the real deployed runtime proves safe IP pinning, robot handling, complete HTML parsing and unknown/negative states against controlled public fixtures. Then enable **BOLT_GROWTH_VERIFY_ENABLED=true** on approval.
5. First paid test, after authorization: register Zeus One with generic query "small business bookkeeping software"; manual scan, confirm at most 45 mills reserved, actual source evidence, visibility sample with denominator, no send/publish. Test draft and verify a controlled link as separately authorized. Only then opt in Autonomous mode for selected brands. Confirm the hourly cloud tick and restart-safe state before calling it unattended-ready.
6. Rollback: set both switches false, revert frontend and redeploy previous bolt-api source; leave additive tables intact for evidence. Do not delete existing records. All new activity defaults off, no change to other websites or customers.

## Zeus One-Only Pilot Deployment Checklist (After Spending Hold)

Do **not** push, merge, deploy, or trigger GitHub Actions until Chris explicitly lifts the spending hold.

1. **Isolated PostgreSQL Migration Verification**
   - Apply `supabase/migrations/004_growth_engine.sql` and `supabase/migrations/005_backlink_acquisition.sql` to an isolated/disposable PostgreSQL database.
   - Verify RLS is enabled and all privileges are revoked from `public`, `anon`, and `authenticated` on all 12 growth tables.
   - Run `node --test tests/growth.test.mjs tests/growth-ui.test.mjs tests/backlink-acquisition.test.mjs` (and with `DATABASE_URL` set against the isolated database).
2. **Server Environment Flags (Safe Pilot Defaults)**
   - Keep `BOLT_GROWTH_AUTO_SUBMIT_ENABLED` unset/`false` (manual preparation only until individual directory integrations are verified).
   - Keep `BOLT_MAILBOX_AUTO_ENABLED` unset/`false` until the read-only mailbox provider is configured and verified.
   - Keep `BOLT_GROWTH_VERIFY_ENABLED=true` only after confirming `pinnedHttpsRequest` / `verifyBacklink` in the live Edge runtime.
   - Preserve the shared **$10/UTC month** (`10000` mills) cap across `search` ($3), `draft` ($4), and `visibility` ($3).
3. **Production Deployment (Project `atjmhdhabonolouuiblm`)**
   - Apply `005_backlink_acquisition.sql` additively (preserving all existing records).
   - Deploy `bolt-api` (`index.ts`, `growth.mjs`, `growth-core.mjs`, `growth-providers.mjs`, `growth-verify.mjs`, `growth-adapters.mjs`).
   - Publish `docs/app/index.html` (rebuilt via `python3 tools/port.py`).
4. **Zeus One-Only Pilot Activation**
   - Run `growth_seed_zeus_one` once for `zeusone` to preserve the historical records (`B2B Review Lab`, `The Tool Directory`, `SaaSDirectory.io`) with no invented receipt IDs.
   - Save and approve the `Zeus One` product profile in Product Library.
   - Verify non-Zeus-One brands are blocked from autonomous scheduling and queue processing during the pilot.
   - Confirm manual listing preparation produces `prepared` applications in Approval Center with zero outbound directory POSTs, and manually recorded `publishedUrl` entries remain `editorial_review` until `verifyBacklink` confirms the public anchor.


## Zeus One scheduler isolation (2026-12-30)

A production 10:07 AM Arizona-time combined blog/email cron request timed out at the HTTP caller, then the Growth scan completed at 10:09 AM. The new authenticated `growthOnly` request returns the actual Growth tick result while the existing blog/email cron uses `skipGrowth`. Migration 006 reuses the authenticated server-side cron command, schedules Growth hourly at minute 22, and leaves the legacy job's time and unrelated work unchanged. Deploy the API before applying 006. Verify the dedicated HTTP result plus Growth database run records; a cron dispatch alone is not success. Respect the existing six-hour cooldown, weekly successful-scan interval, $10 shared monthly cap, Zeus One-only restriction and disabled automatic external submission/mailbox flags. Fee qualification requires explicit listing/submission wording, not "for free" in product-pricing text. Search evidence still needs human review before listing submission. A previously queued Fit Small Business article was paused because free product pricing was misidentified as free vendor intake; no submission was sent.

### Stepthrough pilot integration

- The only vendor submission API allowlisted for the Zeus One pilot is Stepthrough's documented validation and submission endpoints. A successful dry run and a fresh owner/queue/fee/lease check are required before the one real POST. An existing receipt or submission date blocks repeat submissions; timeouts and ambiguous receipts require reconciliation.
- Zeus One's existing Stepthrough receipt is tracked without repeating the POST. The hourly Growth cron may poll the vendor's public status endpoint once every six hours while the pilot is scheduled. A positive vendor result enrolls a candidate directory URL; the actual public anchor must pass Bolt's independent verification before publication is recorded. Status polling does not require enabling auto-submit.
- Keep the auto-submit switch off while the existing receipt is awaiting confirmation and no other endpoint has been independently verified. Other directory opportunities continue in manual-preparation mode.
- The read-only mailbox bridge must return explicit recipient and sender authentication metadata. Only aligned DMARC pass or a provider-verified aligned sender counts as trusted; SPF or DKIM alone does not. Only matching Zeus One directory messages are retained. A fee request supersedes editorial approval and is routed to the Approval Center, with no payments or outgoing mail.
- A real mailbox provider, narrowly scoped read-only authorization, and tested normalized API response are still required before enabling the mailbox monitor. Never enter mailbox credentials into the product profile or paste them into the Growth Center.

### Namecheap Private Email (Zeus One only)

Namecheap's OAuth registration accepts a loopback callback; its hosted redirect allowlist did not include the Bolt Supabase endpoint. Do not use another application's redirect URI or share a mailbox password. The supported route is a one-time interactive PC authorization; after it, Bolt polls from the cloud.

1. Update the checked-out Bolt repository to the deployed revision. Install Node 20+ and authenticate the Supabase CLI to the existing Bolt project `atjmhdhabonolouuiblm`.
2. Keep one real Zeus One directory confirmation (Stepthrough or B2B Review Lab) in the support mailbox Inbox. Run **interactively in your own terminal**: `node tools/namecheap-oauth-setup.mjs`.
3. Open the official Namecheap authorization link, sign in as `support@profitharborai.com`, and explicitly choose **Read only**. The helper uses authorization-code PKCE and a one-time loopback callback. It refuses write scope or write tools and verifies a relevant real message with the expected explicit recipient before allowing installation.
4. Confirm the secure upload when prompted. The CLI stores the bootstrap in Supabase Edge Function secrets using a temporary env file, deleted on exit; do not paste the token, password or authorization code into chat, a commit, a log, or the Bolt product profile. The helper enables mailbox polling only after that confirmation.
5. Growth Center → Business email monitor → Poll read-only mailbox, or wait for the hourly scheduler. Status is marked connected only after a successful real provider poll. The backend migrates the credential to Supabase Vault and serializes refresh rotations with a durable lease. Database API roles cannot read the connection metadata or decrypted Vault tokens.
6. Namecheap MCP does not document aligned DMARC sender authentication in its response. Thus the connection records only relevant Zeus One mail from known directory domains, as review-only; it cannot automatically trust a claimed publication or fee request. No message is sent, marked, moved, deleted, or downloaded as an attachment. The independently verified public backlink remains the publication standard.
7. Disconnect in the Growth Center to stop polling and delete the active Vault credential; also remove the bootstrap secret and revoke the grant in Namecheap when retiring the integration. A fresh interactive authorization creates a new generation to reconnect. Growth emergency pause stops scheduled mailbox checks.

The one-time consent and authenticated mailbox poll must be performed by the owner; mocked tests do not count as live connection verification. No new paid service is required.

### Approval semantics

Acknowledging a directory message or approving a prepared manual application is not proof of submission, email verification, publication, or payment. Approval-only actions preserve recorded receipt and publication states, keep uncertain delivery blocked, keep listing-fee requests on hold, and retain prepared manual payloads. They do not requeue applications. After approving a free manual application, use its instructions to submit on the directory, then record the genuine confirmation ID or public listing URL. Bolt independently checks the public backlink before reporting publication. A fee request never authorizes Bolt to pay.

## Zeus One AI-search readiness (GEO)

The Growth Center has a separate **AI-search readiness (GEO)** report. It performs
read-only public checks, not paid AI searches. Only the exact registered Zeus One
pilot origin and four public GET paths are permitted; redirects and oversized
responses are refused. The report checks crawler-specific robots rules for
OAI-SearchBot, Googlebot, Bingbot and PerplexityBot, canonical/index/snippet
metadata, sitemap inclusion, statically readable product/audience/features,
pricing/trial indicators, FAQ headings, product and organization JSON-LD, and
internal pricing links. GPTBot and Google-Extended policy is displayed separately
for information only. No bot impersonation, training-policy changes, ranking
guarantees, or claims of actual indexing are made. Temporary/challenge/unreadable
responses are unknown rather than evidence of missing content.

Run manually via **Check AI readiness** (10-minute cooldown; no paid provider).
When Zeus One cloud scheduling and autonomous Growth are enabled, the hourly
worker runs at most one GEO attempt per seven days, skipping ticks doing a full
paid discovery scan. Emergency pause stops scheduled attempts. The report and
attempt timestamp occupy independent JSON keys in the existing site's
`last_result` (no schema change); backlink scans preserve them. Report checks and
small deterministic canonical/JSON-LD/sitemap proposals are generated
automatically where supported. Review and download proposals using the existing
ZIP builder; these are not website writes. Existing robots restrictions, canonical
values, and noindex are never overwritten. GitHub/hosting write access for
automatic live repairs remains unconnected; the owner must review and apply
source changes, then re-check. The report does not replace grounded AI-mention
samples, search indexing verification, or backlink measurement.
