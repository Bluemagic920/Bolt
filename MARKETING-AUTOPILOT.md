# Bolt Marketing Autopilot — owner-only Facebook pilot

## Status and boundaries
This feature branch adds a cloud-side 30-day **reviewed-asset campaign and
publishing outbox**. It is not a live deployment or a fully automatic media
renderer. The browser is used for editorial review and uploading the final
creative only. After approval, the server can hand future posts to PostTitan
without a browser, owner computer, Buffer, or new model-generation subscription.

- New campaigns start paused; no legacy mode or existing queue is changed.
- No API credentials or owner IDs are committed. The existing server-only
  PostTitan key is reused. The server must explicitly enable
  `BOLT_MARKETING_AUTOPILOT_ENABLED=true`, and the owner must activate each
  campaign separately. Start with Zeus One. Bolt and ProviderGuard are not
  activated automatically.
- Arizona times are 10:00 Zeus One, 12:00 Bolt, 13:00 ProviderGuard; all are
  `America/Phoenix` (UTC−07:00), not the browser's timezone.
- The supplied marketing summary is the basis of the editorial seed pack.
  The original research JSON could not be retrieved; these are newly written
  draft topics, not a verbatim import and not verified competitor ad observations.
- The server does not make live feature/pricing claims or infer owner approval
  from a generic brand's legacy automatic mode. The owner checks the actual
  release and the finished creative before approval. No generated dashboards,
  real customer/clinician information, invented testimonials, or paid ads.
- Each campaign supports 30 distinct draft slots: 10 images, 5 narrated
  videos, 5 product demos, 5 feature highlights and 5 educational posts.
  JPEGs and 15–30 second MP4s with audio tracks are supplied by the owner.
  Actual narration, subtitle accuracy, rights and picture quality require
  review; container metadata is not proof of suitable production quality.
- New research is required for subsequent months; the engine does not
  automatically recycle the starter pack or conjure facts. A server-side
  paid-model budget, research refresh, image compositor and MP4/TTS renderer
  are a separate phase. Existing client Canvas/MediaRecorder video creation
  does not run while the browser is closed.

## Owner workflow
1. Use an exact product brand in Bolt (official website, one brand per site).
   Under Brands → PostTitan, select the matching PostTitan brand and connected
   Facebook destination. No separate Bolt Meta key is needed for this handoff.
2. Brands → Marketing Autopilot → choose an Arizona start date. Prepare the
   built-in 30-day editorial draft pack or import normalized research JSON.
3. Open each slot, review factual scope and CTA, upload an owned JPEG
   (≤4 MiB) or reviewed MP4 (≤25 MiB, 15–30s, audio track), inspect preview and
   explicitly approve the immutable caption/media/destination. Assets are
   in a private owner-only bucket. Monitor existing storage limits; 30
   large files can consume significant quota.
4. Type the exact product's displayed confirmation, e.g.
   `ENABLE Zeus One FACEBOOK`, to allow that campaign's approved future posts.
   Unapproved/late/blocked posts remain held. A second product must be
   authorized separately. Use only one product per shared Facebook Page/day.
5. The server hands eligible posts to PostTitan 15–120 minutes before their
   Arizona posting time. PostTitan must confirm its account is connected,
   key is publish-capable and publishing is on. There is no publish-now
   fallback. PostTitan returns a receipt; Bolt checks it again on later ticks.
6. Use Pause new handoffs to stop fresh dispatches. **Already accepted or
   in-flight posts can still publish.** Check PostTitan's queue and pause
   or remove its accepted posts there if necessary. Returning an unsent
   slot to draft revokes approval. Never reset/resend an unknown outcome.

## Normalized research import
One JSON document per product, with exactly 30 slots in order. Example shape
(the following is one illustrative item, not a complete valid import):
```json
{
  "productId": "zeus_one",
  "slots": [
    {
      "format": "image",
      "topic": "Write clear line items",
      "caption": "Use plain language on an invoice so your customer can understand the work. Explore Zeus One: https://zeusone.profitharborai.com",
      "visual": "One original fictional sample invoice with clear descriptions.",
      "voiceover": "",
      "scenes": [],
      "captions": ["Write clear line items", "Explore Zeus One"],
      "sources": ["https://zeusone.profitharborai.com"]
    }
  ]
}
```
Allowed formats: image, narrated_video, product_demo, feature_highlight,
educational. Narrated formats require a script draft, at least 3 scenes,
at least 2 captions. Source links are evidence candidates for owner review,
not automatically verified. All public CTA links must be HTTPS on the
selected official product domain. No credentials in the research package.

## Deployment (not performed by this branch)
Deploy to an isolated staging database with mock PostTitan first.
Migration 009 is additive, has RLS and denies direct client access to campaign
and slot tables; there are owner-qualified policies for the private
creative bucket. It **does not create a cron or active campaign**. Verify
DB/RLS and transactions in Postgres staging, storage insert/read permissions,
actual PostTitan response shapes, deploy credentials and production limits.
The service-role key is used server-side only to read the approved file.

After explicit deployment authorization:
1. Review/apply migration `supabase/migrations/009_marketing_autopilot.sql`
   using the normal repository deployment process. Deploy the updated
   `bolt-api` (including its three new marketing modules) with existing
   authentication behavior; ensure the autopilot environment gate is absent
   or false. Verify normal Bolt, growth, blog and PostTitan operations.
   Do not invoke a legacy cron as a test (it can perform real work).
2. Deploy the regenerated `docs/app/index.html` (build:
   `python3 tools/port.py`) and confirm the owner-only panel opens; non-owner
   must receive 403. Keep existing publishing configurations unchanged.
3. Only after a disabled pilot is verified, provision the separate
   authenticated scheduler using existing pg_cron/pg_net and existing
   `bolt_config.alerts_key`. Substitute the verified Bolt project URL below.
   This job is intentionally omitted from the migration and must not be
   installed before owner authorization. Never copy the credential into SQL,
   GitHub, logs, or chat. Existing auth key is referenced at execution:
```sql
select cron.schedule('bolt-marketing-autopilot','11,41 * * * *',$job$
  select net.http_post(
    url := 'https://<verified-bolt-project-ref>.supabase.co/functions/v1/bolt-api',
    headers := jsonb_build_object('Content-Type','application/json',
      'x-alerts-key',(select value from public.bolt_config where key='alerts_key')),
    body := '{"marketingOnly":true}'::jsonb,
    timeout_milliseconds := 120000
  );
$job$);
```
   Use the same restricted cron credential handling already used in Bolt;
   monitor actual HTTP outcomes, not just pg_cron submission success.
   Official scheduling reference:
   https://supabase.com/docs/guides/functions/schedule-functions
4. Keep the gate disabled until the migration, RLS, mock concurrency, existing
   features and scheduler health have been verified. Then enable the environment
   gate, prepare a paused Zeus One campaign, verify its real destination/lease,
   approved content and existing calendar. The owner activates the product
   separately; an expressly authorized first post verifies true publication.
   Do not infer customer API approval from an owner-only successful post.
5. Rollback: pause the campaign and remove/disable the cron, set the global
   environment gate false, and inspect PostTitan's accepted queue. A pause
   cannot revoke remote accepted posts. Roll back the frontend/server if
   needed; retain the outbox/receipts for reconciliation, do not drop them.

## Safety & verification
- Deliberately uses a durable before-send marker and a stable external ID.
  Claiming uses row locking and a unique campaign/product/date, page/day,
  normalized-caption hash and unique approved-asset hash. An uncertain
  send is resolved only with a read-only external-ID lookup. The new adapter
  creates at most once, never updates an existing remote post and never
  uses Buffer. A crash before the marker can reclaim the slot; after it,
  no automatic resubmit. Late work is marked missed, never pushed immediately.
- A Jaccard caption check is a conservative heuristic, not semantic proof of
  originality. Existing Bolt Facebook queue collisions are checked before
  approval and dispatch. External manual posts, direct PostTitan or Buffer
  additions and races outside the Bolt outbox cannot be guaranteed deduplicated.
  Review old schedules; do not run competing publishing campaigns.
- Owner review ties the canonical JSON content hash to the exact media bytes,
  and the selected destination is checked again immediately before handoff.
  Server sends precisely the verified bytes. A missing asset, changed hash,
  wrong brand/permission or stale posting window blocks the slot.
- Tested locally: `node --test tests/*.test.mjs` (74 passed, including 20 new
  tests and 7 existing PostTitan tests); actual locally generated JPEG and MP4
  metadata/hash checks; regenerated build plus JS/TS syntax checks.
  The integration tests use fake providers and in-memory transaction
  contracts. No new services, live requests, production database changes,
  live social posts, paid calls, or GitHub Actions were used. Postgres
  migration/concurrency and real deployed integration remain staging checks.
