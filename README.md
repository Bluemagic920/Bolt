# Bolt by Zeus One

**One click and your marketing strikes.**

Bolt is a ProfitHarbor AI marketing tool. You paste a business website and Bolt learns the brand: its voice, colors, fonts, logo and products. It then creates social posts with branded images, ads, email series, SEO blog articles and a month-long posting calendar. Approved posts are sent to Buffer, which publishes them to Facebook, LinkedIn, Instagram and other networks.

## What's in this repo

| Path | What it is |
| --- | --- |
| `app/index.html` | The whole Bolt app: one self-contained page. Today it runs as a Claude artifact and uses Claude for writing, a private per-user store for data, and the Supabase and Buffer connectors. |
| `supabase/migrations/001_reader.sql` | The website reader, image reader and post-image store (Postgres `http` extension, private `reader` schema). |
| `supabase/functions/img64` | Edge function that fetches a public image and returns it as base64 for the image reader. |
| `supabase/functions/media` | Edge function that serves post images publicly so Buffer can download them. |

## Features

- **Brand DNA from a URL:** voice, audience, offers, colors, fonts, logo and product photos
- **Content studio:** social posts with images, Facebook/Instagram ads, Google search ads, email series and SEO blog articles
- **Branded graphics:** 5 layouts and 4 sizes (square, portrait, story, wide), downloadable as PNG
- **Calendar:** "Plan my month", approve each post or post automatically
- **Buffer publishing:** a per-brand choice of social accounts, scheduled at the post's date and time
- **SEO check:** a 0-100 score, plain-language fixes, a better title and description, and AI-search tips
- **Find clients:** checks prospects' sites and writes personalized pitch emails and follow-ups
- **Today's ideas:** daily post, ad and email ideas for each brand

## PostTitan (owner only for now)

Bolt can hand approved posts to [PostTitan](https://posttitan.profitharborai.com), which schedules and publishes them. Bolt keeps working, with Buffer, when PostTitan is off or not connected.

- **Connect:** in PostTitan open Integrations → API keys, create a key for the program "Bolt", and paste it in Bolt's Settings. The key is kept in `bolt_secrets`, which only the server can read.
- **Choose accounts:** Brands → PostTitan sets the PostTitan brand and accounts for each Bolt brand. "Send approved posts automatically" is off until you turn it on, per brand.
- **No double posts:** every post carries Bolt's own id, and a post PostTitan may have is never sent to Buffer.
- **Code:** `supabase/functions/bolt-api/posttitan.mjs` (server), `tools/posttitan.js` (page), `tests/posttitan.test.mjs`. Likes, reach and clicks are not reported yet.
- **Deploy in this order:** migration `008_posttitan.sql`, then the `bolt-api` function, then `docs/app/index.html`.

## Deploying the Supabase pieces

1. Apply `supabase/migrations/001_reader.sql`, replacing `<PROJECT_REF>` and `<IMG64_KEY>`.
2. Deploy `img64` and `media` with JWT verification off (both check their own inputs).
3. Set the `IMG64_KEY` edge-function secret to the same value used in the SQL.

## Roadmap

- Branded short videos for TikTok, Reels and Shorts
- A standalone version for profitharborai.com: customer logins (Supabase Auth), AI through the Anthropic API, Stripe billing, and per-customer social connections
