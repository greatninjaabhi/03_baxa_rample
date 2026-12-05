# Rample Video Studio (v4)

An implementation of **PRD v4: Rample Video Studio**, built on the v3 baseline (PRD v3: Rample.ai Video Marketing Pipeline, BAXA Consulting, Fall 2026; `02_BAXA_RAMPLE` at commit `c9f7410`). Local small businesses of any type turn a one-line idea, or no idea at all, into a short vertical ad built from their own photos.

## What v4 adds

| Milestone | Requirement | Where |
| --- | --- | --- |
| M1 | AM4-1 Off, Pause and Review first are honored at every point up to posting; held videos keep the manual path | `pipeline/automation.ts` (`cancelInFlight`, `downgradeQueued`), `pipeline/publish.ts` (`runFinalChecks`, `processPublishJobs`), `pipeline/assemble.ts` (`deliver`), `core/automation-rules.ts` (`postingDecision`) |
| M1 | AM4-2 Policy approvals enforced before rendering and before posting; invalidated on setting, cap and Ops changes | `automation.ts` (`invalidatePolicies`, `policyStatus`), `render.ts` (`startRender`) |
| M1 | AM4-3 Run lease, retry ladder, stuck-run sweeper; photos or settings make an owner-fixable retry due at once | `automation.ts` (`schedulerTick`, `endWithoutVideo`, `sweepStuckRuns`), `core/automation-rules.ts` (`retryPlan`, `SKIP_CODES`) |
| M1 | AM4-6 A missing voiceover is never a silent success: voice_status, technical check, downgrade, Retry voiceover | `voice/index.ts`, `assemble.ts`, `publish.ts` (voice check) |
| M2 | AM4-4 / AM4-5 / AM4-7 Cap-driven cadence, slots in the owner's time zone (DST-safe), no instant run, "Make my first video now", grace window | `core/schedule.ts`, `automation.ts`, Marketing page |
| M2 | AM4-9 "This week" status panel | `pipeline/status.ts`, Marketing page |
| M3 | AM4-8 Claude vision check of the raw clips before assembly (own job step), re-render, borderline and error fail safe | `core/visual-qa.ts`, `pipeline/qa.ts`, `scripts/qa-calibrate.ts`, Models page |
| M4 | AM4-13 ElevenLabs voice service: retries, quota, concurrency, fit, cache, cost per video, loudness and ducking | `voice/`, `usage.ts`, `media/assembly.ts`, `scripts/voice-smoke.ts` |
| M4 | AM4-14 Typed brief facts and a real call to action | `core/brief.ts`, `pipeline/concepts.ts` (`conceptToBrief`) |
| M4 | AM4-11 No subtitles by default, verified business details only, presets on both assembly paths, restyle without re-render | `core/caption-style.ts`, `core/details.ts`, `core/text-plan.ts`, `media/assembly.ts`, Profile and project pages |
| M4 | AM4-12 Post caption preferences, enforced in code; Regenerate caption | `core/caption-prefs.ts`, `pipeline/storyboard.ts` |
| M5 | AM4-10 Email alerts (Resend), preferences, one per kind per day, reminder, deliveries on Ops | `email/`, `pipeline/notify.ts` |
| M6 | AM4-15 Built-in US calendar, promotion timing, owner calendar with mutes | `core/calendar-builtin.ts`, `core/calendar.ts`, `pipeline/calendar.ts`, `/calendar` |
| M6 | AM4-16 / AM4-17 Ten idea types with prerequisites and rotation; 4 scored candidates per run, Claude only breaks ties; Suggest ideas shows the top 3 of 6 | `core/ideation.ts`, `pipeline/concepts.ts` |
| Later | AM4-18 "Approve the plan first" | `automation.ts` (`approvePlan`), project page |

Schema changes are in `db/migrations/0009_automatic_mode_v4.sql` (there is still no 0004). Open-question defaults follow the PRD's suggested answers (Q1 to Q23); for example Q1 lets submitted jobs finish, Q3 drops `settings_version`, Q4 runs QA as its own step, Q5 uses Resend, and Q9 runs QA on Manual Mode videos as a warning only.

## UI: Create → Post → Results

The app keeps the team's colors (dark navy, orange accent) and is written for busy, non-technical owners: bigger text, plain words, one main action per screen, and everything else under **More options**. The top bar (a bottom bar on phones) has five tabs: **Home** (`/dashboard`: what needs you, make a video, this week's auto-posting), **My videos** (`/drafts`; `/posted` redirects there), **Photos** (`/onboarding`), **My business** (`/profile`, with **Holidays & events** at `/calendar`) and **Auto-posting** (`/marketing`). **Make a video** is `/create`; **Help** is `/help`. The Rample team tools (review queue, video models, operations) are in the Account menu. Each project page (`/projects/[id]`) shows the screen for its stage:

| Stage | Screen |
| --- | --- |
| Brief written, no storyboard | Brief |
| Storyboard draft or revised (or `?view=shots`) | Manual mode: shot cards, whole voiceover, "Before you post" (acknowledge, then approve) |
| One shot | Edit shot (`/projects/[id]/shots/[n]`): description, voiceover, on-screen text, duration, photo, scoped "describe what to change" |
| Rendering, checking or assembling | Creating your video (progress steps) |
| Finished, not posted | Your video is ready: Approve & post, or Edit; caption, restyle and rating below |
| Post queued, posting or failed | Posting results, with Reconnect and Retry (no new renders) |
| Posted (or `?view=results`) | Posted: status, link, cost and caption per platform |

**Make a video** offers three choices. **Let me watch it first** drafts and approves the plan, makes the video, then waits for the owner (`projects.autopilot` with `autopilot_post = false`, migration `0016`). **Post it for me** does the same and queues the post through the usual final checks (`autopilot_post = true`, `deliver` in `assemble.ts`); it posts once per project and never without a voiceover. **Show me the plan first** is the manual path: edit every scene and word, then approve. The finished-video page has one **Post to Instagram** button and a **Want to change something?** box (the Advanced editor's Ask Rample, shared in `src/components/AskRample.tsx`); the Advanced editor keeps every detailed control. Only Instagram Reels is wired up, so the Figma's TikTok, YouTube, credits/quality and engagement metrics are not shown.

## Run it

Requirements: Node 22+, FFmpeg/ffprobe on the PATH.

```bash
npm install
```

```bash
npm run dev
```

Copy `.env.example` to `.env.local` and set `ACCOUNT_EMAIL` and `ACCOUNT_PASSWORD` (12+ characters) to whatever sign-in you want. Open http://localhost:3000, sign in with them, fill in the business profile, upload 6+ photos covering 4+ areas, and start a video. Every scene is rendered by a real video model through Higgsfield or Pika, so `HIGGSFIELD_API_KEY` and/or `PIKA_API_KEY` is required and every render spends real credits; there is no mock media mode. Without a Claude key, a deterministic stand-in writes the briefs and storyboards; without Instagram keys, a demo connection is used and nothing is posted.

Every scene is an AI-animated clip. The registry holds only Kling 4.0, Seedance 2.5 and Wan 3.0 Prime, and Claude picks the best one per scene on quality alone; cost is never a routing factor. There are no still-photo, zoom or pan scenes.

**Pre-production test mode** is on unless `PRE_PRODUCTION=false`: Automatic Mode can be tested from the Marketing page with *Run an automatic video now* (any number of times) and *Advance now*, with no Instagram linking (a demo connection is used while Instagram is in demo mode), no consent box, and no weekly cap, 24-hour gap or 14-day variety rule. Set `PRE_PRODUCTION=false` in Vercel to restore those gates for launch.

**Review tab: major problems only.** Nothing has to be accepted: there is no reviewer step before Auto-post and no grading of model picks. A video goes to the Review tab only when a scene fails on every model or the finished file fails its technical check twice. While anything is waiting, every page shows a red *Action needed* banner with an *Open the Review tab* button, the Review link shows a red count, and the notification links straight there.

This version has a single account that can use every page, including the Review tab, Model registry and Ops tools. Its sign-in comes only from the `ACCOUNT_EMAIL` and `ACCOUNT_PASSWORD` environment variables (password 12+ characters); there is no built-in login in the code, and without both nobody can sign in. There is no sign-up; the account is created on its first login, and changing the email renames the same account (its business and videos stay). A new password ends every session made with the old one.

**Security.** Sign-in is limited to 10 attempts per address and 30 in total per 15 minutes; actions that call Claude, a video model or a voice are limited to 60 per hour, photo uploads to 300 per hour and new voice samples to 30 per hour (`src/lib/server/rate-limit.ts`, counters in the `rate_limits` table). Every page sends a Content Security Policy, HSTS, `X-Frame-Options: DENY`, `nosniff`, a referrer policy and a permissions policy (`next.config.ts`). Redirects after a form only go to paths on this site, unexpected errors are logged rather than shown, uploads are read by FFmpeg from local files and image or audio formats only, and every Supabase table has row-level security with no policies (the app uses the service role on the server).

Set the keys in `.env.example` to go live piece by piece (Claude, providers, Shotstack, ElevenLabs, Instagram, Supabase). Media is always live (real AI motion from Kling, Seedance and Wan) and spends real provider credits with **no spend gate and no budget cap**: rendering starts as soon as a storyboard is approved (or an automatic run builds one), and spend is only recorded in the monthly ledger. Each video in the Content Studio shows its **API cost in dollars**: video renders (billed seconds times Higgsfield's published per-second price for Kling 4.0, Seedance 2.5 and Wan 3.0 Prime, successful renders only) plus every Claude call made for it, priced from its token usage, including its share of the idea batch it came from. Photo tagging is library-wide and not charged to any one video.

## Checks

```bash
npm test
```

```bash
npm run typecheck
```

```bash
npm run build
```

```bash
npm run router-test -- router-test.csv
```

```bash
npm run concept-test -- concept-test.csv
```

```bash
npm run voice-smoke
```

```bash
npm run qa-calibrate -- labels.csv qa-calibration.csv
```

`npm test` also runs the v4 acceptance tests: `tests/v4-core.test.ts` (rules) and `tests/v4-pipeline.test.ts` (every AM4-1 row, policy invalidation, scheduler lease, retries and recovery with a fake clock, cap cadence, the voice service against a stub ElevenLabs server, each visual-check branch, details-only golden frames, email delivery, and a 12-run rotation simulation at a cap of 3). The extended concept test runs 8 automatic runs per sample profile across calendar windows and reports distinct types and invented facts (must be 0). `voice-smoke` and `qa-calibrate` call the real providers and are not part of `npm test`.

`npm test` runs unit tests for every rule and an end-to-end test of the whole pipeline with a test-only fake video provider (Manual Mode, provider fallback, assembly and technical checks, Suggest ideas, steer, Review first, Auto-post with no reviewer step, major problems reaching the Review tab, database-enforced consent gate). The two harnesses are the offline router test (30 prompts, CSV for UI/UX grading) and the concept test (10 profiles from different industries, zero invented facts required).

## How the PRD maps to the code

| PRD | Where |
| --- | --- |
| Schema (Section 11), DB-enforced consent gate | `db/migrations/0001_init.sql` (render gate dropped in `0006_remove_render_gate.sql`) |
| Model registry: Kling 4.0, Seedance 2.5, Wan 3.0 Prime (Higgsfield and Pika models only) | `db/migrations/0003_top_models_all_animated.sql` |
| Gemini Omni 1.2 Flash (Pika); the Pika backups for Higgsfield models were removed in `0020_no_pika_backup.sql` | `db/migrations/0017_pika_backup_and_gemini_omni.sql` |
| Fact validator (6.1, 6.2, FR-31.11) | `src/lib/core/facts.ts` |
| Storyboard hard limits and hook rule (6.4, 6.5, FR-7, FR-33) | `src/lib/core/storyboard-rules.ts` |
| Routing rules, pick validation, usable rule (5) | `src/lib/core/router-rules.ts` |
| Retries, version state machine (FR-18/19/21/27/35) | `src/lib/core/pipeline-rules.ts` |
| Library minimum, variety, eligibility, technical check (7) | `src/lib/core/automation-rules.ts` |
| Claude prompts, structured outputs, mock | `src/lib/server/ai/` |
| Brief, storyboard, routing, revisions, approval | `src/lib/server/pipeline/storyboard.ts` |
| Render service | `src/lib/server/pipeline/render.ts` |
| Assembly and delivery | `src/lib/server/pipeline/assemble.ts`, `src/lib/server/media/assembly.ts` |
| Concepts, Suggest ideas, steer | `src/lib/server/pipeline/concepts.ts` |
| Automatic Mode runs, scheduler, settings | `src/lib/server/pipeline/automation.ts` |
| Final checks and publish queue | `src/lib/server/pipeline/publish.ts`, `src/lib/server/social/instagram.ts` |
| Review tab actions, feedback | `src/lib/server/pipeline/review.ts`, `feedback.ts` |
| Job runner | `src/lib/server/jobs.ts`, `src/instrumentation.ts`, `scripts/worker.ts` |
| Pages | `src/app/` |

## Section 15 gaps, as addressed here

- **Accounts**: this version uses one hardcoded account with access to everything; sessions are stored hashed.
- **Job runner**: jobs advance from an in-process loop, `npm run worker`, or `/api/cron/tick`; nothing depends on an open page.
- **No automated visual QA**: only provider-failure retries (primary, then fallback, then a person) and the final technical check.
- **Monthly budget and spend gate**: removed. Spend is recorded per month for reporting only; no approval or budget check runs before a scene job.
- **Full fact validator**: checks brief (flags), storyboard, voiceover, overlays, caption, dates and promotions, with one regeneration.
- **Hook leads with the offer**: an error, not a warning.
- **Router input**: Claude gets the full brief and each scene's photo tags.
- **Render time shown**: per-job elapsed time and time left.
- **Voiceover and music in every video**: ElevenLabs when configured, otherwise FFmpeg's built-in voice; licensed tracks from `MUSIC_TRACKS` when configured, otherwise no music (a video with no voiceover is silent).
- **Overlays**: assembled with FFmpeg (or Shotstack when its key is set).
- **Registry evaluations**: test-scene scores, observations, and the usable rule are stored and reported.
- **Offline router test**: `npm run router-test`.

## Not verified against live services

There were no keys for Claude, Higgsfield, Pika, Shotstack, ElevenLabs, Supabase, or Meta while this was built, so the live adapters are type-checked but untested end to end. The three registry models call the Higgsfield API (`https://api.higgsfield.ai`, `Authorization: Key KEY_ID:KEY_SECRET`) with request bodies taken from Higgsfield's published API references (November 2026); verify with one live render before relying on them. Gemini Omni 1.2 Flash runs through the Pika API (`https://api.dev.pika.art`, `Authorization: Bearer PIKA_API_KEY`); Higgsfield's API does not offer it. Kling 4.0, Seedance 2.5 and Wan 3.0 Prime run only on Higgsfield; Pika is used only for Gemini Omni ($0.121 per second at 1080p). When a provider answers "out of credits", its models are left out of routing and fallbacks for 30 minutes, so a failed scene falls back to a model on a provider that still has credits instead of another model that would fail the same way. Models whose provider lacks a key are not offered to Claude. The Pika request bodies follow Pika's catalog (`GET /catalog/apis/{api_id}?expand=inputs`, December 2026). The Instagram adapter follows the Instagram API with Instagram Login; confirm the AI-label parameter name (`IG_AI_FLAG_PARAM`, default `is_ai_generated`) with Meta.

## Deployment notes

**Production is the `main` branch.** Every push to `main` deploys to production on Vercel, with the database and storage in Supabase. Other branches get preview deployments only.

On Vercel the app uses a static FFmpeg build bundled from `@ffmpeg-installer/ffmpeg` (the system `ffmpeg` is used when one is installed), the DejaVu font in `assets/fonts`, and `/tmp` for its local file cache, with Supabase Storage as the durable copy. That build has no built-in voice, so set `ELEVENLABS_API_KEY` for voiceover; without it a video with spoken lines gets voice_status "failed", Auto-post waits for the owner, and the project page offers Retry voiceover (v4 never substitutes a silent track). Photos upload one at a time and large ones are shrunk in the browser, to stay under Vercel's 4.5 MB request limit. Each job step must finish within the function time limit (300 s on Hobby).

Set `ACCOUNT_EMAIL`, `ACCOUNT_PASSWORD`, `DATABASE_URL` (Supabase pooler), `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `APP_SECRET`, `CRON_SECRET`, `APP_URL` and `RUN_WORKER_IN_PROCESS=false` on the web app. For long renders you can instead run `npm run worker` on a server with FFmpeg against the same database and storage. PGlite is for local development and tests only.

**Voiceover and text.** By default a video has one continuous voiceover read across the whole video (no pauses between scenes); owners can switch to a separate line per scene (Profile, or per video in the advanced editor). Captions, subtitles and business details are a layer drawn over the finished video at assembly: the AI clips never contain text, so changing words, style or voiceover never re-animates a scene.

**Caption style** (`src/components/CaptionDesigner.tsx`, on My business and in the Advanced editor). Owners pick a quick look or set the font (8 bundled fonts, see `assets/fonts/README.md`), text color, size (S to XL), background (box, highlight bars, outline, shadow or none, with its own color and strength), where captions go (top, upper, middle, lower or bottom; the headline moves out of their way) and the animation (none, fade, slide up, pop, typewriter, word by word, karaoke or big words), plus ALL CAPS. A live preview plays the result. `src/lib/core/caption-anim.ts` compiles each caption into timed pieces that the FFmpeg drawtext renderer, Shotstack and the preview all draw, so they match; word timing follows the length of each word across the time the line is spoken. Styles saved before this keep their look (every new option defaults to the original). Ask Rample understands these options too.

**Advanced editor** (`/projects/<id>/editor`, `src/lib/server/pipeline/editor.ts`). After a video is made, owners can edit the voiceover and its mode, on-screen text and style, the post caption, ask Rample for a change in plain words (one Claude call; the plan and its cost are shown before anything changes), and redo or replace a single scene. Only what changes is redone: caption edits touch nothing else, text/style/voice edits re-assemble from the existing clips (no video credits; the voice is re-read only when its words or mode change), and a redo or replacement re-animates that scene alone. An edited video never auto-posts; it waits for the owner. No extra API keys are needed.

**Rendering after approval runs on its own.** Approving a storyboard, approving an automatic plan, "Make my first video now" and "Run an automatic video now" submit every scene at once and keep the render moving in the background (`src/lib/server/drive.ts`): it checks the providers every 5 seconds, assembles the video as soon as the last clip is ready, and before each function's 300 s limit hands off to a fresh one through `/api/cron/drive` (needs `APP_URL` and `CRON_SECRET`). A provider job still pending after 12 minutes moves to its fallback model.

**Scheduled runs and posts: the database scheduler.** Vercel Hobby crons run only once a day and GitHub's 5-minute schedule often runs hours apart, so the reliable trigger is Supabase itself: put your production domain in `db/supabase/scheduler.sql` and run it once in the Supabase SQL editor (after the app has connected at least once). It uses `pg_cron` and `pg_net` to call `/api/cron/kick` every minute with a token stored in the `scheduler_token` table, so no secret has to be copied anywhere. Each kick starts any due automatic run, then keeps ticking every 5 seconds for most of the minute while renders, checks, assembly or posts are in flight; an idle minute costs one quick tick. `vercel.json` (daily) and `.github/workflows/cron-tick.yml` (every 5 minutes, needs repository secrets `APP_URL` and `CRON_SECRET`) remain as backups.

## Music

Every video has music unless the owner turns it off. **My business → Music** (also on **Auto-posting**) sets the default for every new video, automatic ones included: *Rample picks* (a track that fits the video's mood; optionally a brand-new AI track for each video), *Always my track* (an uploaded song or any library track), or *No music*, plus the volume (quiet, medium, loud), fades, and "softer while someone is talking" (ducking under the voiceover). The **Advanced editor → Music** card changes one video: mood, a specific track, no music, the mix, or *Make a new track for this video*. Ask Rample understands music requests too ("calmer music", "no music", "make a new song"). Changing music only re-assembles the video; no scene is re-made.

Tracks come from: Rample's starter library (`assets/music`, original tracks synthesized by `scripts/make-starter-music.py`, free to use), licensed tracks in `MUSIC_TRACKS`, owner uploads (MP3/M4A/WAV up to 40 MB, uploaded in 3 MB pieces, converted to MP3, first 3 minutes kept, rights confirmed), and AI tracks composed through the Pika API (Pika Music, about $0.015 per minute, instrumental, made to the video's length; needs `PIKA_API_KEY`). A new video starts composing its track while its scenes animate and waits up to 4 minutes for it after the clips are done, then falls back to the library. The composed track's cost is counted in the video's cost.
