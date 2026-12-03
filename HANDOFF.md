# Bolt handoff

> Update (Dec 3, 2026): the three features below (review posts, a week of posts from each article, agency branding) are now built and live. This file stays as a guide to how Bolt is put together.

You are picking up work on **Bolt by Zeus One**, an AI marketing app for small businesses and the agencies that serve them. Read this whole file before changing anything.

## What Bolt is

- Live app: https://bolt.profitharborai.com/app/ (landing page at https://bolt.profitharborai.com/)
- Sold by ProfitHarbor AI: Starter $29/mo (1 brand), Agency $79/mo (10 brands + Find clients), Done-For-You $299. 7-day trials.
- Main areas (top menu): **Create**, **Calendar**, **Results**, **Find clients**, **Brands**, plus Settings and the "Ask Bolt" helper.
- Look: sky background `#EAF2FF`, blue `#2F5BFF`, yellow `#FFD21F`, ink `#1B2A6B`; fonts Fredoka (headings) and Nunito (body); a lightning-bolt mascot drawn by `mascot(mood,w,cls)` (moods: `ready`, `work`, `yay`). Keep this style: bright, friendly, rounded, plain language.
- Writing style for all on-screen text: short, plain, sentence case, says exactly what happens ("Make a week of posts", not "Submit"). No jargon, no exclamation-heavy marketing copy.

## Repository: `Bluemagic920/Bolt` (public)

```
docs/                 GitHub Pages site served at bolt.profitharborai.com
  index.html          landing page
  app/index.html      THE APP (generated: do not edit by hand)
  review/index.html   public client-approval page (?t=token)
  unsubscribe/        public unsubscribe page (?c=contact id)
tools/
  studio-index.html   APP SOURCE: edit this
  shim.html           sign-in, settings, storage and server bridge for the web version
  video.js            video maker (music, voiceover, sound effects)
  port.py             build: python3 tools/port.py  -> writes docs/app/index.html
supabase/functions/   server code (Deno edge functions), deployed separately
  bolt-api/           main API (signed-in user actions + hourly cron)
  bolt-review/        client approval page API + unsubscribe
  bolt-alerts/        daily alert emails (Resend)
  bolt-dfy/           Done-For-You: client intake, owner Clients page, 'work in their account',
                      auto-planning next month (22nd), approval link email (26th), report (1st); pg_cron every 15 min
```

**Build after every app change:** `python3 tools/port.py` (prints `ok <size>`). `port.py` patches the source with exact string replacements and stops with an error if a target string is missing. If you change text that `port.py` looks for, update `port.py` too. Commit both `tools/studio-index.html` and the rebuilt `docs/app/index.html`.

**Check JavaScript syntax before committing:** pull the inline `<script>` blocks out of `docs/app/index.html` and run `node --check` on them.

## How the app works (web version)

- One HTML file; global state `S` (`S.brands`, `S.posts`, `S.images`, `S.saved`, `S.leads`, ...). `brand()` returns the current brand.
- Storage: `put(collection, obj)` / `del(collection, id)` save to the Supabase table `bolt_docs` through the shim. `rid()` makes ids. `ymd(date)` gives `YYYY-MM-DD`.
- AI writing: `await ask(prompt)` returns parsed JSON (the server calls Claude and counts usage). Always start prompts with `brief(b)` so the brand's voice, offers and rules are included. Prompts must say "Reply with only JSON ...".
- Images: `paint(canvas, brand, graphic, size)` draws a branded post graphic. A graphic is `{template, imageId, headline, sub, cta}`; templates are in `TEMPLATES` (`showcase, photo, split, statement, tips, question, asis`). `gFix(g,b)` cleans one up.
- Posts: `{id, brandId, date, time, platform, hook, caption, hashtags[], graphic, status:'draft'|'approved'|'scheduled', createdAt}`. Brands set to post automatically (`b.mode==='auto'`) get `status:'approved'`; others start as `draft`. Approved posts go to Buffer through `syncBuffer()`.
- Useful existing helpers: `addToCal(list)` puts posts on free calendar dates; `planMonth()`; `openPost(p)` opens the post editor; `makeVideo(b,p,onStep,opts)` in video.js; `toast(text)`; `esc()` for HTML escaping; `isWeb()` is true on the website version.
- Server calls from the app: `await BOLT.api({action:'...', ...})` (signed-in user's token is added for you). The client approval API is called with `BOLT.sb.functions.invoke('bolt-review',{body})` (see `review()` in the source).
- Results tab: `viewResults(app)`; the monthly report data object is built there and sent with `action:'send_report'` (server builds the email in `reportHtml()` in bolt-api).
- Brands page sections are `<details>` blocks rendered in `viewBrands`; each has a `renderX(b)` function (`renderSite`, `renderShare`, `renderList`, `renderChannels`).

## Server (Supabase project `atjmhdhabonolouuiblm`)

- Edge functions are Deno + `npm:postgres`. `bolt-api` checks the user's sign-in itself (deployed with verify JWT off) and checks the plan with `active(a)`; AI usage is counted with `useQuota(a,'ai'|'images')`.
- Secrets (already set in Supabase, never put them in code or the repo): `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `STRIPE_SECRET_KEY`, `RESEND_API_KEY`, `GITHUB_BLOG_TOKEN`.
- Deploy a function with the Supabase CLI (`supabase functions deploy bolt-api --no-verify-jwt --project-ref atjmhdhabonolouuiblm`) or the Supabase dashboard. Keep `verify_jwt` **off** for bolt-api, bolt-review and bolt-alerts (they do their own checks).
- Plan names in `bolt_accounts.plan`: `starter`, `agency`, `dfy`; owner account has `is_owner = true`.

## Rules

1. Never commit API keys, passwords or tokens. Never paste them into chat.
2. Never invent reviews, testimonials, prices, statistics or awards. Bolt's prompts already forbid this; keep it that way.
3. Work on a branch, open a pull request, merge to `main`. GitHub Pages republishes in about a minute.
4. Don't delete data or tables. Database changes go in a new migration (add tables/columns; don't drop).
5. Keep the web app working for people already using it: new fields on brands/posts must be optional.

---

## Feature 1: Turn reviews into posts

**Goal:** the owner pastes real customer reviews; Bolt turns each into a branded "What our customers say" graphic and caption, ready for the calendar.

- Where: a new Create tool `testimonial` ("Review posts", "Turn real reviews into posts"). Add it to `TOOLS`, `ICON`/`ICON_TINT`, the tool panel and results rendering, following how other tools are wired.
- Input: a textarea where the owner pastes one or more reviews, each with the reviewer's first name or initials and star rating if known. Also a "Paste from Google" note explaining how to copy reviews. Add a required checkbox: "These are real reviews from real customers."
- AI prompt (with `brief(b)`): for each review, keep the customer's words. It may shorten to a short excerpt, but must not change meaning or add claims. Write a caption thanking the customer, plus a graphic `{template:'statement' or 'question' style, headline: short quote excerpt in quotation marks, sub: "– First name, Google review", cta}`. Reply JSON `[{"quote":"","name":"","caption":"","hashtags":[],"graphic":{...}}]`.
- Add a new graphic template `review`: big quotation mark, the quote, star row (★ drawn as text) and the name, in brand colors. Add it to `paint()` and `TEMPLATES`.
- Results: same cards as Social posts with "Add to calendar" (use `addToCal`) and "Download image".
- Save the reviews on the brand (`b.reviews`) so the owner doesn't have to paste them again; mark which ones were used.

## Feature 2: One article becomes a week of posts

**Goal:** from any blog article Bolt wrote, one tap makes 5 social posts, 1 short video post and 1 email, spread over the next 7 days.

- Where: on each article card in blog results (search for `r.tool==='blog'` in `renderResults`), add a button "Make a week of posts from this". Also on saved blog articles.
- AI prompt (with `brief(b)` and the article title + body, trimmed to about 6,000 characters): 5 social posts across the brand's chosen platforms (`S.platforms` or the brand's channels), each with a different angle (key tip, myth vs fact, question, quick list, "read the full article" with the site link), each with a `graphic`; plus 1 short video script (hook + 2 lines + call to action, same shape the video maker uses); plus 1 email (`subject`, `preview`, `body`) linking to the article.
- Put the 6 posts on the calendar over the next 7 days with `addToCal` (or explicit dates), status draft/approved per brand mode, and tag them `fromArticle: <article slug or title>`. Save the email to `S.saved` as a 1-email series so it can be sent with "Send to my email list".
- Show a summary toast and a "See them in Calendar" button.
- Uses 1 AI request.

## Feature 3: Your own logo for agencies (white label)

**Goal:** Agency, Done-For-You and owner accounts can show **their agency's** name, logo and color instead of Bolt on what clients see.

- Settings: add an "Your agency branding" section in Settings (in `tools/shim.html` settings panel or as a Brands-level card in the app) with agency name, logo upload (shrink to under 200 KB PNG/JPEG data URL), main color, and reply-to email. Only show it when the plan is agency, dfy or owner (`BOLT.me().plan`).
- Storage: save on the server so public pages can read it: new table `bolt_agency (user_id uuid primary key, name text, logo text, color text, reply_to text, updated_at timestamptz)` with RLS enabled and no public policies; new bolt-api actions `agency_get` / `agency_set` (check plan server-side).
- Client approval page: in `bolt-review` `list`, also return the agency branding for `s.user_id` (if set and the plan qualifies). In `docs/review/index.html`, show "Prepared by <agency name>" with their logo in the header and replace "Made with Bolt" in the footer with the agency name. Use their color for buttons only if it has enough contrast with the text (otherwise keep Bolt's yellow).
- Monthly report email (`reportHtml` in bolt-api) and the report on screen: show the agency name/logo at the top and "Prepared by <agency>" instead of "Sent by ... using Bolt" when set. Email logos must be an https image, not a data URL: upload the logo with the existing `reader.save_media` helper (see `sendToBuffer` / `sharePreviews` for how) and store the URL.
- Starter accounts keep Bolt branding.

## When you're done

- Build (`python3 tools/port.py`), syntax-check, commit, PR, merge.
- Deploy any changed edge functions.
- Test in the live app with a real account: make review posts, make a week from an article, set agency branding and open a client approval link and send yourself a report.
- Write a short note of what changed and anything not finished.

## Other ideas (not started; only if asked)

Carousel posts (multi-slide), "snap a photo, get a post" phone flow, printable flyers/QR posters, weekly "Bolt brief" email to owners, giveaway maker.

## Recently added (built but only lightly tested live)

Results tab (report, what's working, AI search check), client approval links, Find clients follow-up reminders, holidays and local events in Calendar, email list + series sending (Resend, hourly cron in bolt-api, unsubscribe page). If you see bugs in these, fix them as part of your work.
