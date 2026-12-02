# PRD and Integration Guide: Rample Video Studio into Rample.ai

**Audience:** the Rample.ai owner, and the Claude Code session they run in the rample.ai codebase.
**Source system:** this repository (Rample Video Studio v4, built by BAXA Consulting, Fall 2026), live at https://03-baxa-rample.vercel.app.
**Goal:** move the full AI video pipeline built here into the existing rample.ai product, inside its **Marketing** area (Posts, Create, Library), so that every Rample business can make, schedule and post short vertical videos made from its own photos.

---

## 0. Instructions for Claude Code (read this first)

You are integrating a working, tested video pipeline into an existing product. You need two codebases open:

1. **The host:** the rample.ai codebase (your current working directory).
2. **The source:** this repository (`03_baxa_rample`). Clone it next to the host, or ask the owner to share it. Every file path in this document is relative to the source repository.

Work in this order:

1. **Discover the host before you change it.** Find its language, framework, database, ORM, job or queue system, file storage, auth and tenancy model (user, business, team), and how it stores: the business profile, services and prices, the Library, social account connections, notifications, the weekly posts plan, and the Ask Rample AI chat. Fill in the mapping table in Section 6 with real host names, and show it to the owner before writing code.
2. **Pick the integration approach** in Section 5 based on what you found. Default: port the engine as a module inside the host if the host backend is TypeScript or JavaScript on Node. Otherwise run it as a separate service.
3. **Port in the phases of Section 12.** Each phase ends with its acceptance checks passing. Do not start the automation phase before manual videos work end to end.
4. **Keep the rules in Section 9.** They are the product. Most of them exist because a real render, a real post or a real bill went wrong without them.
5. **Reuse the host's UI system.** Do not copy this repository's pages, CSS, navigation or login. Rebuild screens with the host's components, following the flows in Section 4 and the screen mapping in Section 7.
6. **Ask the owner** the open questions in Section 14 when you reach them. Do not guess pricing, platforms or what customers are charged.
7. **Never commit secrets.** API keys go in the host's secret store.

What you may copy almost unchanged: `src/lib/core/` (pure TypeScript rules with no framework, database or network code), the prompts in `src/lib/server/ai/prompts.ts`, the provider request configs in the `model_registry` seed migrations, the FFmpeg assembly in `src/lib/server/media/`, the fonts in `assets/fonts/` and the starter music in `assets/music/` (licenses are in `assets/fonts/licenses/` and the asset READMEs).

What you must adapt: everything in `src/lib/server/` that reads or writes the database, storage, auth, notifications or social accounts.

What you must not bring over: the single hardcoded account (`src/lib/server/accounts.ts`, the login page), the five-tab navigation, `src/app/globals.css`, PGlite, the demo Instagram connect page (`src/app/marketing/connect-mock`), and this app's own security headers and rate limiter if the host already has equivalents.

---

## 1. Product summary

Local service businesses (salons and barbershops first, but the pipeline works for any business type) need short vertical videos for Instagram Reels and similar feeds, and they do not have the time or skill to film and edit them. Rample Video Studio turns the business's **own photos** into a 10 to 15 second vertical video ad:

- Claude writes the plan (brief, scenes, voiceover, on-screen text, caption and hashtags) using **only facts the business has written down**, so prices, addresses and deals are never invented.
- Each scene is one of the business's photos animated by a top AI video model (Kling 4.0, Seedance 2.5, Wan 3.0 Prime through Higgsfield; Gemini Omni 1.2 Flash through Pika). Claude picks the best model for each scene based on quality.
- ElevenLabs reads the voiceover. Music comes from a starter library, licensed tracks, the owner's uploads or an AI-composed track.
- FFmpeg (or Shotstack) assembles the clips, voice, music, captions, prices, address and logo into a 1080x1920 MP4. **Text and logos are added only in assembly, never by a video model**, because video models warp text.
- The video is posted to Instagram Reels with the AI-generated label, either after the owner taps **Approve & post** or automatically on a weekly schedule.

Two ways to use it, as in the team's PRD:

| Mode | Where in Rample | What happens |
| --- | --- | --- |
| **Manual** (Create) | Marketing > Create > Video | The owner types a one-line idea (or taps a suggested idea), chooses how hands-on to be, and gets a video. They can edit every scene, word and photo before or after it is made. |
| **Automatic** (Weekly posts) | Marketing > Posts | Rample picks an idea each week from the business's services, deals, photos and the holiday calendar, makes the video, and either waits for a one-tap approval or posts it at a set time. |

Core philosophy from the team's notes: **less work, not more software.** Quality comes before cost. The AI presents what the business already has; it does not invent anything about the business.

---

## 2. What exists today in the source system

### 2.1 Feature inventory

| Area | Feature | Source |
| --- | --- | --- |
| Business facts | Name, type, audience, services with separate name and price fields, address, phone, hours, booking link, call to action, tone, brand colors, logo, time zone, extra facts | `src/app/profile/page.tsx`, `src/components/ServicesEditor.tsx`, `business_profiles` |
| Business facts | Deals (promotions) with offer text, price and dates | `promotions` table, profile page |
| Business facts | Holidays and events: a built-in US calendar, the owner's own events, closures and holidays, and a Mute switch per item | `src/lib/core/calendar-builtin.ts`, `src/lib/core/calendar.ts`, `src/lib/server/pipeline/calendar.ts` |
| Photos | Upload (shrunk in the browser to stay under request limits), rights confirmation, customer-face consent, disable or delete | `src/lib/server/pipeline/assets.ts`, `src/components/UploadPhotos.tsx` |
| Photos | Claude vision tagging per photo: area (11 areas), angle, subject, people, faces, customer face, visible text, quality issues, animation suitability, motion tags | `tagPhoto` in `src/lib/server/ai/`, `src/lib/core/vocab.ts` |
| Photos | Library minimum: 6 usable photos from 4 areas before a video can be made; a checklist of requested shots | `src/lib/core/automation-rules.ts` (`libraryStatus`), `REQUESTED_SHOTS` |
| Ideas | 10 idea types (offer, service showcase, space highlight, welcome, booking reminder, seasonal, event, team intro, process, location spotlight) with prerequisites checked in code | `src/lib/core/ideation.ts`, `CONCEPT_TYPES` |
| Ideas | Candidate scoring 0 to 100 (rotation 30, timing 25, photo 20, feedback 10, facts 10, hook 5); Claude only breaks close ties | `src/lib/core/ideation.ts` (`SCORE_WEIGHTS`) |
| Ideas | "Suggest ideas": 6 candidates scored, top 3 shown with why each was picked | `suggestIdeas` in `src/lib/server/pipeline/concepts.ts` |
| Ideas | "Steer": the owner tells automatic mode what to talk about between two dates (for example a sale) | `setSteer` and `endSteer` in `concepts.ts` |
| Planning | Brief from a one-line idea, with at most one clarifying question | `improveBrief`, `answerClarifying` in `storyboard.ts` |
| Planning | Storyboard: scenes with role (hook, showcase, proof, cta), photo, duration, motion prompt, voiceover line, on-screen text; caption and hashtags | `generateStoryboard` in `storyboard.ts` |
| Planning | Hard validation and one automatic regeneration: runtime, scene counts and lengths, hook rules, fact check, text-photo rule | `src/lib/core/storyboard-rules.ts`, `src/lib/core/facts.ts` |
| Planning | Per-scene model routing by Claude, validated in code against hard constraints | `route` in AI, `src/lib/core/router-rules.ts` |
| Planning | Edit by chat ("describe what to change"), inline edits per scene, version history | `reviseByChat`, `reviseInline`, `src/app/projects/[id]/shots/[n]/page.tsx` |
| Rendering | Queue, submit, poll, timeout and cancel, fallbacks to other models, out-of-credits detection, Review tab when every model fails | `src/lib/server/pipeline/render.ts`, `src/lib/server/providers/index.ts` |
| Quality | Claude vision check of the raw clips before assembly, with a re-render on another model (can be turned off with `VISUAL_QA=off`; see Section 14) | `src/lib/server/pipeline/qa.ts`, `src/lib/core/visual-qa.ts` |
| Quality | Technical check of the final file (duration, streams, resolution, loudness) | `assemble.ts`, `publish.ts` |
| Audio | ElevenLabs voice with a vetted voice list, voice samples, per-scene or one continuous voiceover, fit-to-scene, caching so edits do not re-bill | `src/lib/server/voice/` |
| Audio | Music: starter tracks, licensed tracks, owner uploads, AI-composed track through Pika, ducking under the voice | `src/lib/server/music.ts`, `src/lib/core/music.ts` |
| Assembly | 1080x1920 MP4 with captions, details (offer, address, hours, call to action), logo and end card; caption designer with presets, fonts, colors, placement and animation | `src/lib/server/media/assembly.ts`, `src/lib/core/caption-style.ts`, `src/components/CaptionDesigner.tsx` |
| After the video | Advanced editor: change caption, text, voice, music or one scene; only what changed is redone; "Ask Rample" turns a plain request into an edit with one Claude call | `src/lib/server/pipeline/editor.ts`, `src/components/AskRample.tsx` |
| After the video | Owner feedback: thumbs up or down, a required reason on thumbs down, 1 to 5 stars | `src/lib/server/pipeline/feedback.ts` |
| Posting | Instagram Reels (Instagram API with Instagram Login), AI label, publishing limit check, final checks before every post, retry and reconnect | `src/lib/server/social/instagram.ts`, `src/lib/server/pipeline/publish.ts` |
| Automation | Settings: Off, Review first, Auto-post; 1 to 3 videos a week; posting slots in the owner's time zone (DST safe); "Approve the plan first"; Pause | `src/lib/server/pipeline/automation.ts`, `src/lib/core/schedule.ts`, `src/app/marketing/page.tsx` |
| Automation | Scheduler with a run lease, stuck-run sweeper, retry ladder, owner-fixable skips (for example "add photos"), 14-day variety rule, 24 hours between auto posts | `automation.ts`, `src/lib/core/automation-rules.ts` |
| Automation | "This week" status panel in plain words | `src/lib/server/pipeline/status.ts` |
| Notifications | In-app notifications and email alerts (Resend), one per kind per day, preferences | `src/lib/server/pipeline/notify.ts`, `src/lib/server/email/` |
| Costs | Dollar cost per video: video seconds times the model's per-second price, plus every Claude and ElevenLabs call attributed to that video | `src/lib/server/usage.ts` |
| Staff tools | Review tab (major problems only), model registry (enable, pin, evaluations), ops page (jobs, deliveries, costs) | `src/app/staff/`, `src/lib/server/pipeline/review.ts`, `registry.ts` |
| Security | Rate limits, signed media links, same-origin checks on actions, encrypted social tokens, security headers, safe FFmpeg input | Section 10 |

### 2.2 Tech stack of the source

- Next.js 15 (App Router, server actions posted through `/api/do/[name]`), React 19, TypeScript, Zod 4, Vitest.
- Postgres (Supabase in production, PGlite locally) with plain parameterized SQL through `q`, `one`, `maybe` in `src/lib/server/db.ts`. Migrations in `db/migrations/` run on startup.
- Supabase Storage (private bucket) for every file; `/api/media/...` checks a signed link and redirects to a short-lived Supabase URL.
- FFmpeg and ffprobe (`@ffmpeg-installer/ffmpeg` on Vercel).
- Vercel hosting. Background work runs from an in-process loop, `npm run worker`, `/api/cron/tick`, and a self-chaining "drive" function that keeps one project moving after approval (`src/lib/server/drive.ts`).

### 2.3 External services

| Service | Used for | Key | Notes |
| --- | --- | --- | --- |
| Anthropic Claude | Photo tagging, briefs, storyboards, routing, captions, edits, idea tie-breaks, visual check | `ANTHROPIC_API_KEY`, optional `CLAUDE_MODEL` | Claude only returns text and JSON. It never gets tools that call providers. Without a key a deterministic stand-in runs (local development only). |
| Higgsfield | Kling 4.0, Seedance 2.5, Wan 3.0 Prime | `HIGGSFIELD_API_KEY` as `KEY_ID:KEY_SECRET` | Prepaid credits. Out of credits shows up as a failed job, not a rejected request (see Section 9.4). |
| Pika (dev.pika.art) | Gemini Omni 1.2 Flash, AI music | `PIKA_API_KEY` | Prepaid balance. Pika is used only for Gemini Omni and music, not as a backup for Higgsfield models. |
| ElevenLabs | Voiceover | `ELEVENLABS_API_KEY`, optional `ELEVENLABS_VOICE_ID`, `ELEVENLABS_MODEL_ID` | Required in production; without it, videos with spoken lines are marked voice "failed" and never auto-post. |
| Meta (Instagram) | Posting Reels | `INSTAGRAM_APP_ID`, `INSTAGRAM_APP_SECRET` | Professional accounts only. Redirect URI `${APP_URL}/api/instagram/callback`. In the host, reuse its existing Instagram connection instead (Section 6). |
| Resend | Email alerts | `RESEND_API_KEY`, `EMAIL_FROM` | Replace with the host's email system. |
| Shotstack | Optional cloud assembly | `SHOTSTACK_API_KEY` | FFmpeg is used when absent. |
| Supabase | Database and storage | `DATABASE_URL`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_BUCKET` | Replace with the host's database and storage. |

Other settings: `APP_SECRET` (signs media links and sessions), `CRON_SECRET` (protects cron routes), `TOKEN_ENCRYPTION_KEY` (encrypts social tokens), `PRE_PRODUCTION` (test mode, on unless `false`), `VISUAL_QA` (`off` disables the vision check), `MUSIC_TRACKS` (licensed tracks), `RUN_WORKER_IN_PROCESS`. The full list with comments is in `.env.example`.

---

## 3. The pipeline, end to end

```
 Business facts + Library photos + Calendar + Deals
                 |
                 v
 [Idea]  manual one-liner | Suggest ideas | weekly automatic pick (scored, rotated)
                 |
                 v
 [Brief]  Claude: goal, audience, offer, hook idea, CTA  (fact-checked; maybe 1 clarifying question)
                 |
                 v
 [Storyboard]  Claude: 3 to 5 scenes, photo per scene, motion prompt, voiceover, on-screen text,
               caption, hashtags  -> code validation + fact check (1 regeneration on failure)
                 |
                 v
 [Routing]  Claude picks a model per scene from the registry; code enforces hard constraints
                 |
                 v
 [Approval]  owner taps Approve (manual) | policy approval (automatic, invalidated on setting changes)
                 |
                 v
 [Render]  one job per scene: submit -> poll -> store clip
           failure: next model in the scene's fallback list; out of models: Review tab
                 |
                 v
 [Visual check]  optional Claude vision check of raw clips; re-render a bad scene once
                 |
                 v
 [Voice + music]  ElevenLabs per scene or continuous; music track chosen or composed
                 |
                 v
 [Assembly]  FFmpeg/Shotstack: clips + voice + music + captions + details + logo -> 1080x1920 MP4
             technical check of the file
                 |
                 v
 [Deliver]  Off/held -> owner | Review first -> awaiting approval | Auto-post -> publish queue
                 |
                 v
 [Publish]  final checks (connection, voice, technical, limits, AI label) -> Instagram container
            -> publish -> permalink; owner feedback (thumbs, stars, reason)
```

### 3.1 Status models

- `projects.status`: `brief`, `storyboard`, `rendering`, `qa`, `assembling`, `needs_review`, `complete`, `failed`, `deleted`.
- `storyboard_versions.state`: `draft`, `revised`, `approved`, `rendering`, `in_review`, `complete`, `failed`. Every edit makes a new version; versions are never overwritten. Scenes whose photo, prompt, duration and model did not change reuse the earlier clip (`reused_from_scene_id`), so edits do not re-bill.
- `scenes.render_status`: `pending`, `not_needed`, `queued`, `rendering`, `done`, `failed`, `needs_review`.
- `render_jobs.status`: `queued`, `submitted`, `succeeded`, `failed`, `cancelled`, `blocked`, with a unique `idempotency_key` and `attempt_number`.
- `final_videos.publish_state`: `not_posted`, `awaiting_approval`, `approved`, `rejected`, `expired`, `posted`, `held`. `voice_status`: `ok`, `none`, `builtin`, `failed`.
- `automation_runs.status`: `pending`, `scheduled`, `running`, `retrying`, `awaiting_plan`, `done`, with `outcome`, `skip_code` and `retry_reason`.

### 3.2 Background work (the "tick")

`src/lib/server/jobs.ts` runs these steps in order, each isolated so one failure never stops the rest:

1. Sweep stuck automation runs.
2. Scheduler: start runs for businesses that are due.
3. Submit queued render jobs.
4. Poll submitted render jobs (store clips, apply fallbacks, time out and cancel).
5. Poll AI music compositions.
6. Advance versions whose clips are all done (to the visual check or assembly).
7. Visual check step, then assembly again for checked versions.
8. Process the publish queue.
9. Expire videos waiting too long for approval; expire unapproved plans; send expiry reminders.
10. Check social connections.
11. Deliver email notifications.

In the host, run this as a recurring job every few seconds to a minute on its queue or cron system, with one tick at a time per business (the source uses a process-level guard and database leases). The "drive" chain in `src/lib/server/drive.ts` exists only because Vercel Hobby cron is slow; replace it with an immediate job enqueue after approval if the host has a real queue.

Every job step must finish within the host's function or worker time limit. Assembly of a 15 second video with FFmpeg must fit inside one step (the source runs it within Vercel's 300 second limit).

---

## 4. User flows to rebuild in the host

These are the flows as they work today. Rebuild them with the host's components and wording style. Screens are described by purpose, not by this repository's layout.

### 4.1 Make a video (Marketing > Create > Video)

The host's Create tab already has "What do you want to make?" with Text post, Image post and **Video**. When the owner picks Video:

1. **"What should we post about?"** One text box. Empty is allowed: Rample picks the idea.
2. **"Suggest a topic"** maps to Suggest ideas: show 3 ideas, each with why it was picked; tapping one fills the brief.
3. **"Use my photos or video"** maps to choosing Library photos to prefer. Videos in the Library are not used yet (Section 13).
4. **Library check.** If the business has fewer than 6 usable photos from 4 areas, show how many are missing and link to the Library with the requested shots checklist. Do not let a video start.
5. **"When it's ready..."** three choices:
   - **Let me watch it first:** Rample drafts and approves the plan, makes the video, then waits. The owner posts with one tap.
   - **Post it for me:** same, then posts after the final checks. Posts once per project, never without a voiceover.
   - **Show me the plan first:** the manual path. The owner edits every scene and word, then approves. Nothing is rendered before approval.
6. **"Customize"** (the host's platforms, goal and brand voice panel) feeds the brief: platform, goal and tone.

### 4.2 The plan (storyboard) screen

Shot cards in order, each with its photo, duration, what the scene shows, its voiceover line and on-screen text. Below: the whole voiceover, caption and hashtags, music and voice choice. Actions:

- **Edit a shot:** description, voiceover, on-screen text (90 characters max), duration, swap photo, or "describe what to change" for that shot only. Version history with "Viewing" and "Current".
- **Describe what to change** for the whole plan (chat revision).
- **Before you post:** an acknowledgment, then **Approve the plan**. Show the estimated cost if the host bills per video (Section 14).

### 4.3 Making the video

Progress steps (Writing the plan, Animating scene N of M with the model name and time left, Checking, Adding voice and music, Putting it together). Pages refresh themselves. The owner can leave; a notification arrives when it is ready.

### 4.4 Your video is ready

The video player, **Approve & post** (or **Post to Instagram**), and **Want to change something?** (Ask Rample: a free-text request that becomes a planned edit the owner confirms). Below: caption (editable, "Regenerate caption"), caption style designer, music, voice, feedback (thumbs up or down, a reason on thumbs down, 1 to 5 stars), cost, and Delete. Warnings shown when relevant: the basic voice was used, the visual check spotted something, the technical check failed.

### 4.5 Posting results

Status per platform (queued, posting, posted with a link, failed with Reconnect and Retry). Retrying never re-renders. The host's Posts tab "Posted" list (last 14 days) should include videos.

### 4.6 Weekly posts (Marketing > Posts)

The host already has a "Weekly posts" card with Needs you, Connect, Pause and Settings, plus "Coming up", "Posted" and "How posts are chosen". Add video to it:

- **Settings:** Off, Review first (make it, then wait for approval), Auto-post. Videos per week (1 to 3). Posting days and times in the business's time zone, or "post as soon as it's ready". "Approve the plan first" (the owner approves each plan before rendering). Steer: what to talk about between two dates.
- **Coming up:** the next planned video with its idea, planned post time and state (waiting for photos, planned, making, waiting for you, scheduled).
- **This week:** what happens next in plain words (`weekStatus` in `src/lib/server/pipeline/status.ts`).
- **How posts are chosen:** the idea types, the calendar, the scoring and the variety rule, in plain words.
- **Needs you:** a red action item when a video waits for approval, a run was skipped for an owner-fixable reason (for example "add photos", "connect Instagram"), or a video went to staff review.

### 4.7 Library (Marketing > Library)

The host's Library already stores photos, videos, logos, website images and AI-made images, with categories and pins. For each photo the pipeline needs the Claude tags and the crops in Section 6.3. Show, per photo: its area (for example Storefront, Team, Finished work), a "usable for video" badge or the reason it is not (too small, blurry, has a watermark), and the consent and rights toggles. Show the requested shots checklist when the library is below the minimum.

### 4.8 Business details

Services & pricing, Website and Settings already exist in the host. The pipeline reads from them (Section 6.2). Add only what is missing: call to action text, deals with dates, hours, holidays and events with Mute, and the video text style (caption designer). Prefer adding these to the existing pages over a new page.

### 4.9 Staff tools (Rample team only)

Review tab (videos with major problems only: a scene failed on every model, or the final file failed its technical check twice), Model registry (enable, disable, pin, evaluations, prompt guidelines, costs) and Ops (jobs, deliveries, costs, errors). These go in the host's internal admin area, behind staff-only access. In the source they are open to the single account; in the host they must not be visible to customers.

---

## 5. Integration approach

### Option A: Engine as a module inside the host (recommended when the host backend is TypeScript or JavaScript on Node)

```
host app
 |- UI (host components): Create > Video, Posts > weekly video, Library tags, staff admin
 |- video engine module
 |   |- core/        copied from src/lib/core (pure rules)
 |   |- ai/          prompts + Claude calls
 |   |- pipeline/    storyboard, render, qa, assemble, publish, automation, editor, concepts
 |   |- providers/   Higgsfield + Pika adapters
 |   |- media/       FFmpeg assembly
 |   |- voice/, music
 |   |- adapters/    NEW: tenancy, business facts, library, storage, social, notify, jobs, billing
 |- host database: video_* tables (Section 8)
 |- host worker/cron: runs the tick (Section 3.2)
```

Steps: copy `src/lib/core` as is; copy `src/lib/server/{ai,pipeline,providers,media,voice,music.ts,usage.ts}`; replace imports of `db.ts`, `storage.ts`, `auth.ts`, `audit.ts`, `social/`, `email/`, `jobs.ts`, `drive.ts` with adapters onto host services; translate the migrations to the host's migration tool; rebuild UI.

### Option B: Engine as a separate service

Deploy this repository's server code headless (no pages) as an internal service with its own Postgres and storage, and add a small authenticated internal API: create project, get project, approve, edit, post, list videos, automation settings, library sync, webhooks back to the host for notifications and status. The host calls it server-to-server with a shared secret and the host's business id. Choose this when the host is not on Node, or the owner wants the video engine isolated.

Trade-off: Option B duplicates business facts and library data (they must be synced) and splits notifications and billing across two systems. Option A keeps one source of truth. Either way, the engine needs FFmpeg on the machine that assembles, and a worker that can run 1 to 2 minute steps.

---

## 6. Integration seams (adapters to write)

Fill the "Host" column during discovery. Each seam lists what the engine needs.

| Seam | Source today | Host (fill in) |
| --- | --- | --- |
| Tenancy: who owns a video | `business_profiles.id`, one business per user (`owner_user_id` unique) | Host business or account id; many users per business |
| Current user and permissions | `requireUser()` in `src/lib/server/auth.ts`, single account | Host session; staff vs customer roles |
| Business facts | `business_profiles` columns, `promotions`, `calendar_items` | Services & pricing, Website, Settings |
| Library photos | `assets` table + Supabase Storage | Host Library items and storage |
| File storage | `src/lib/server/storage.ts`: put, get local path, signed URL, short-lived public link | Host storage |
| Social connections and posting | `social_connections`, `src/lib/server/social/instagram.ts` | Host Settings connections (Instagram, Facebook, LinkedIn, Google Business) |
| Notifications | `notifications` table, Resend email | Host bell and email |
| Background jobs | `jobs.ts` tick, `drive.ts`, `/api/cron/*` | Host queue or cron |
| AI chat | `AskRample.tsx` + `planEdit` | Host "Ask Rample AI" |
| Weekly plan | `automation.ts` scheduler and `business_profiles` automation columns | Host weekly posts planner |
| Billing and credits | `usage.ts` (dollar cost per video), no limits | Host Money page / plan limits |
| Analytics | `post_insights` table (unused) | Host Analytics |
| Staff admin | `src/app/staff/*` | Host internal admin |
| Audit log | `audit_events` | Host audit or activity log |

### 6.1 Tenancy and auth

- Replace `business_profiles.owner_user_id` with the host's business id. Every engine table is scoped by `business_id` and every query filters by it (verified in the security review). Keep that property: every read and write of a project, asset, version, scene, final video or run must check it belongs to the caller's business.
- Staff tools require a host staff role. Customers never see the model registry, Review tab, Ops page, model names in errors, or provider errors.

### 6.2 Business facts

The fact validator (`src/lib/core/facts.ts`) and the details overlays (`src/lib/core/details.ts`) only allow prices, discounts, dates, times, addresses and phone numbers that appear in the business facts or an active deal. Build one adapter that returns the `BusinessContext` used by `src/lib/server/pipeline/context.ts` from the host's own data: name, business type, audience, tone, services (name and price), address, phone, hours, booking link, call to action text, brand colors, logo path, time zone, extra facts, active promotions (offer text, price, start and end date). Read it live; do not copy facts into a second table that can drift.

Host fields that are missing today (likely: call to action text, deals with dates, hours, owner calendar items with Mute, caption style, caption preferences, voice and music defaults) go in a `video_business_settings` table keyed by the host business id, or onto the host's business table.

### 6.3 Library

For each host Library photo the engine needs, in a side table keyed by the host Library item id (`video_asset_tags`):

- **Derived files:** a 1080x1920 crop used as the start frame for the video model (`crop_path`), and a small thumbnail. Made with FFmpeg at upload or on first use (`makeDerivatives` in `src/lib/server/media/ffmpeg.ts`).
- **Claude tags:** `area` (one of 11), `angle`, `subject`, `people_visible`, `faces_visible`, `customer_face`, `text_visible`, `quality_issues`, `animation_suitability`, `motion_tags`, `tag_status`.
- **Checks:** `low_res` (short side under 720 px), `bad_orientation`, `rights_confirmed` (required, enforced by a database check), `consent` (required when a customer's face shows), `disabled`.

Tag new photos in the background when they enter the Library, not when a video starts. Which Library sources are eligible is an owner decision (Section 14); the recommended default is uploaded and website photos only, not "Made by Rample AI" images, because the team's research says the AI should present what the business really has.

### 6.4 Storage

The engine stores: original photos (if not already in the host), crops, thumbnails, rendered clips, voiceover files, music, final videos, posters. Required behaviour:

- Private storage; links to the browser are signed and expire. The source rounds expiry times to a window (`stableExpiry` in `storage.ts`) so the same link is reused and the browser caches it, and the media route answers with a redirect to the storage provider's signed URL so files never stream through the app server. This fixed a large bandwidth bill on Vercel; keep the idea.
- Video providers and Instagram need a **public URL** for the start image and the final video. The source issues a short-lived public link (`createPublicLink`, `/api/public/[token]`) that is revoked after use.
- FFmpeg needs local file paths; the source downloads to a temp directory and caches.

### 6.5 Social posting

The host already connects Instagram, Facebook, LinkedIn and Google Business. Reuse those tokens. Implement the `PublishAdapter` interface from `src/lib/server/social/instagram.ts` per platform: `checkAccount`, `publishingLimit`, `createContainer` (video URL, caption, AI label), `containerStatus`, `publish`, `permalink`. Today only Instagram Reels is implemented and tested. Requirements:

- Instagram: professional accounts only; video posted as a Reel; the AI-generated label is sent (`IG_AI_FLAG_PARAM`, default `is_ai_generated`; confirm the parameter name with Meta); respect the 24-hour publishing limit.
- Other platforms are new work (Section 13). Check each platform's video API and AI-disclosure rules before promising them.
- Final checks run before every post (`runFinalChecks` in `publish.ts`): connection healthy, voice present or confirmed, technical check passed, visual check passed or acknowledged, publishing limit, automation still on and not paused, policy approval still valid.

### 6.6 Notifications

Kinds sent today: plan waiting for approval, video ready for review, video posted, run skipped (owner-fixable reason), problem (staff review, posting failed, connection broken), expiry reminder. Email at most one per kind per day, with preferences (approvals, problems, posted). Map these to the host's bell (the screenshots show a counter) and email system.

### 6.7 Weekly posts planner

The host already plans weekly text and image posts. Recommended: let the host's planner own the calendar and cadence, and treat a video as one post type inside it. When the planner decides a slot is a video, it calls the engine's `startRun` equivalent with the slot time. The engine's own scheduler (`schedulerTick`, cap 1 to 3 videos a week, slots, lead time from measured render times in `measuredLeadHours`) can be kept if the host planner cannot do this, but then the two must not double-book a slot. Keep from the engine either way: the 24-hour gap between automatic posts, the 14-day variety rule, the owner-fixable skip codes, the plan expiry and the policy approval invalidation (Section 9.6).

### 6.8 Ask Rample AI

The host has a global "Ask Rample AI" chat. On a video page, route video-change requests to the engine's `planEdit` (returns a structured edit the owner confirms, then `applyPendingEdit`). Outside a video, the chat can start a video (create a manual project from the request) or answer "how are videos chosen".

### 6.9 Billing

The engine records the real dollar cost per video (`usage.ts`, `render_jobs.credits_used`, `api_usage`). It has **no spend limit** today by the client's choice (quality over cost). The host must decide whether customers are charged credits per video and whether a plan has a monthly video limit (Section 14). If a limit is added, check it before approval and before an automatic run starts, never mid-render.

---

## 7. Screen mapping (source to host)

| Source page | Purpose | Host location |
| --- | --- | --- |
| `/create` | Make a video | Marketing > Create, "Video" choice |
| `/projects/[id]` | Plan, progress, ready, posting results, posted | A video detail view opened from Create "Latest creation" or Posts |
| `/projects/[id]/shots/[n]` | Edit one shot | Panel or page inside the video detail view |
| `/projects/[id]/editor` | Advanced editor | "More options" inside the video detail view |
| `/drafts` (and `/posted`) | My videos | Create "Latest creation" list and Posts "Posted" |
| `/marketing` | Auto-posting settings and this week | Posts > Weekly posts card, Settings and Coming up |
| `/onboarding` | Photos | Library (tags, usable badge, checklist) |
| `/profile` | My business | Services & pricing, Website, Settings |
| `/calendar` | Holidays and events | Posts > Settings ("How posts are chosen") or Scheduling |
| `/dashboard` | Home: what needs you, this week | Host Home and the Needs you badge |
| `/help` | Help | Host Help |
| `/staff/review`, `/staff/registry`, `/staff/ops` | Staff tools | Host internal admin |
| `/login`, account menu | Single test account | Removed; host auth |

Keep the source's product writing style: plain words for busy owners, one main action per screen, everything else under "More options". Never show model names, provider errors or prompts to customers.

---

## 8. Data model to create in the host

Translate the migrations in `db/migrations/` (0001 to 0022; there is no 0004) to the host's migration tool. Prefix engine tables with `video_` or put them in their own schema. Replace `business_profiles` and `assets` with the host's tables plus the side tables in Section 6.

| Table | Purpose | Keep / change |
| --- | --- | --- |
| `projects` | One video idea and its lifecycle; `origin` manual, suggested or auto; `autopilot`, `autopilot_post`; voice, music, text style, pending edit | Keep, `business_id` becomes the host id |
| `storyboard_versions` | Immutable plan versions with approval (person or policy), caption, hashtags, visual check result | Keep |
| `scenes` | Scene per version: role, duration 1 to 8 s, photo, treatment, motion prompt, model and fallbacks, clip, voiceover, on-screen text, detail kind | Keep; `background_asset_id` points to the host Library item |
| `render_jobs` | Provider jobs with idempotency key, attempt, cost, failure kind | Keep |
| `final_videos` | Assembled file, poster, technical and visual check, voice status, publish state, revision | Keep |
| `video_voiceovers` | Continuous voiceover per video | Keep |
| `publish_jobs`, `check_results` | Publish queue and the final checks log | Keep; add platform when more platforms arrive |
| `social_connections` | Encrypted tokens | Replace with the host's connections |
| `automation_runs`, `policy_approvals`, `scheduler_token` | Automatic runs, approvals, scheduler lease | Keep or merge with the host planner (Section 6.7) |
| `concepts`, `steers` | Idea candidates with scores; steer periods | Keep |
| `calendar_items`, `calendar_mutes` | Owner calendar and mutes of built-in items | Keep unless the host has a calendar |
| `promotions` | Deals | Keep unless the host has deals |
| `video_feedback` | Thumbs, reason, stars, redo | Keep |
| `human_reviews` | Staff review decisions | Keep |
| `model_registry`, `model_pins`, `registry_meta`, `router_decisions` | Models, pins, versions, routing decisions | Keep; seed from migrations 0003, 0017, 0020, 0021 |
| `music_tracks` | Uploaded and composed tracks | Keep |
| `api_usage`, `budget_ledger` | Cost tracking | Keep, feed the host's billing |
| `notifications`, `notification_deliveries` | In-app and email | Replace with the host's system |
| `audit_events` | Audit log | Replace or keep |
| `rate_limits`, `sessions`, `users`, `public_links` | Source infrastructure | Replace with host equivalents |
| `visual_checks`, `post_insights` | Visual check detail; unused insights table | Keep `visual_checks` if the check stays; `post_insights` for future analytics |

The model registry seed is the most important data to carry over: each row holds the provider endpoint, `request_config` (submit, poll and cancel templates), allowed durations, per-second cost, latency, `best_for` and `avoid_for` tags, and `prompt_guidelines` that Claude follows when writing that model's prompt. Current production values:

| Model | Provider | $ per second | Notes |
| --- | --- | --- | --- |
| Kling 4.0 | Higgsfield | 0.1257 | Strong faces and realistic motion; allowed for photos with visible text |
| Seedance 2.5 | Higgsfield | 0.1177 | Best physics in the team's tests; allowed for photos with visible text |
| Wan 3.0 Prime | Higgsfield | 0.051 | Good motion; avoid for visible text |
| Gemini Omni 1.2 Flash | Pika | 0.1214 | Follows detailed directions; avoid for visible text; always makes sound, which is removed |

---

## 9. Rules that must survive the port

These are tested in `tests/` and are the reason the pipeline is safe to run unattended.

### 9.1 Facts and text

1. The video may only state prices, discounts, dates, times, phone numbers and addresses that appear in the business facts or an active deal (`src/lib/core/facts.ts`). The brief, storyboard, voiceover, on-screen text and caption are all checked, with one regeneration, then an error.
2. Video models never draw text, prices or logos. All text is added in assembly. Prompts tell models: no speech, no on-screen text, no new objects, background exactly as in the photo.
3. By default (`text_mode: details_only`) the video shows only verified business details (offer, address, hours, call to action) and no subtitles. Subtitles are a setting.
4. No words like "today" in automatic videos, because a video can post days after it is made.
5. A steer that mentions a price or date is accepted as a topic only, with a warning to add the deal.

### 9.2 Storyboard limits (`src/lib/core/vocab.ts` `LIMITS`, `src/lib/core/storyboard-rules.ts`)

- Runtime 10 to 15 seconds. 1 to 8 scenes, target 3 to 5. Each scene 1 to 8 seconds within the model's allowed durations.
- Scene 1 is the only hook, lasts 3 seconds or less, and leads with the offer or the most striking visual, never a logo or slow intro. A hook that does not lead with the offer when there is one is an error.
- Overlay text at most 90 characters; at most 3 detail overlays, each on screen for at least 2 seconds.
- A scene whose photo shows text (a sign, logo, menu) lasts **5 seconds or less** and may only use Kling or Seedance. In production, garbled text came only from photos that already had text; Wan and Omni garbled it most often.
- Voiceover pace about 2.8 words per second. A line that does not fit its scene is re-read up to 1.15x faster once, then the scene fails with "shorten this line". Never cut mid-word.
- Shot preference: over-the-shoulder, from behind, close-ups of hands, products and finished work, environment motion. Full faces doing complex actions are a last resort. (The team's model tests: hair cutting, clippers and scissors are "high risk" on every model.)

### 9.3 Routing

- Claude picks a model per scene on quality only; cost is not a factor (client decision).
- Code validates every pick: model enabled and usable, start image supported, duration allowed, aspect ratio 9:16, hard constraints from `avoid_for` (for example visible text). Invalid picks are corrected or re-asked.
- Only models whose provider has a key and is not out of credits are offered.
- Each scene gets an ordered fallback list from the same filtered set.

### 9.4 Rendering and spend safety

- One render job per scene per attempt, with a unique idempotency key. At most 3 attempts per scene, then the Review tab.
- Poll timeout = max(25 minutes, 6 x the model's typical latency). A timed-out job is cancelled at the provider when it allows it, so it is not billed twice.
- **Out of credits:** Higgsfield accepts jobs and then fails them when the account is out of credits. The adapter detects this (`isOutOfCredits`), and that provider's models are left out of routing and fallbacks for 30 minutes, so a scene falls back to a provider that still has credits instead of cascading through models that fail the same way.
- Each model runs only on its own provider. There is no hidden backup provider.
- Deleting a project cancels queued jobs and cancels submitted jobs where the provider allows it. Clips already submitted may still be billed by the provider.
- Edits reuse unchanged clips. Restyling text, captions, music or voice never re-renders video.
- Every cost is recorded per video.

### 9.5 Voice

- A missing voiceover is never silent success: the scene and the video get `voice_status` `failed`, the owner sees "Retry voiceover", and the video never auto-posts.
- Voice audio is cached by a hash of text, voice and settings, so retries and reassembly never re-bill characters.
- Voice is ducked under music; loudness is normalized.

### 9.6 Automation and posting

- Off, Pause and Review first are honoured at every point up to posting: turning automation off or pausing cancels in-flight runs or holds their posts.
- Automatic runs need a policy approval, which is invalidated when settings, the weekly cap or staff ops change.
- Owner-fixable problems (too few photos, no connection, missing voice key) skip the run with a clear message and make it due again as soon as the owner fixes it.
- At most one automatic post per 24 hours; the same idea type and photos are not repeated within 14 days; weekly cap 1 to 3.
- A video waiting for approval expires after 7 days, with a reminder on day 5.
- Every post goes through the final checks and carries the AI-generated label.
- **Pre-production test mode** (`PRE_PRODUCTION`, on unless `false`): allows unlimited test runs and skips the consent box, weekly cap, 24-hour gap and variety rule. Must be off at launch.

### 9.7 Feedback and review

- Thumbs down requires a reason; stars are 1 to 5. A thumbs up on a waiting video approves it for posting.
- The Review tab receives only major problems (a scene failed on every model, or the final file failed its technical check twice). There is no reviewer step before normal posting and no auto-post unlock rule (both removed at the client's request).

---

## 10. Security requirements

The source passed an OWASP Top 10 review. Keep these properties in the host:

- **Access control:** every engine query is scoped by business id; staff tools require a staff role.
- **Secrets:** all keys in the host secret store; social tokens encrypted at rest (AES-GCM in `src/lib/server/crypto.ts`).
- **Rate limits** on actions that spend money: making or changing videos (60 per hour per user in the source), photo uploads (300 per hour), new voice samples (30 per hour). Use the host's limiter if it has one.
- **Uploads:** FFmpeg reads only local files and only image and audio formats (`SAFE_INPUT` in `src/lib/server/media/ffmpeg.ts`), so a disguised file cannot make FFmpeg fetch URLs or read server files. Keep this on every FFmpeg call that touches user files.
- **Errors:** unexpected errors are logged; customers see a plain message. Never show provider responses, SQL errors or file paths.
- **Media links:** signed and expiring; public links for providers are short-lived and revoked after use.
- **Redirects** after a form only go to paths on the same site; state-changing requests check same origin (or the host's CSRF protection).
- **Claude** never receives tools that call providers or post; it only returns JSON that code validates with Zod schemas (`src/lib/core/schemas.ts`).

---

## 11. Costs and performance (production observations)

- A 15 second video renders about 15 seconds of AI video: roughly $0.75 to $1.90 in video credits depending on the models picked, plus Claude (a few cents to tens of cents per video, more with edits and the visual check) and ElevenLabs (a few cents).
- Render time is usually a few minutes per scene, and scenes render in parallel, so a video is typically ready in minutes, not hours. Lead time for automatic runs is measured from recent renders (`measuredLeadHours`), and the poll timeout allows up to 25 minutes per clip.
- In a two-day production audit, spend had no runaway loops. Waste came from: Higgsfield failing jobs for lack of credits (fixed with the out-of-credits rule), timeouts that could double-bill (fixed with the longer timeout and cancel), clips for deleted videos that still finished (providers cannot always cancel), and visual check re-renders for garbled text (reduced by the text-photo rule).
- Bandwidth: serve media by redirecting to the storage provider's signed URLs, use stable link expiries, and show 540 px previews in lists (`size=small` in `src/app/api/media/[...path]/route.ts`).

---

## 12. Delivery phases and acceptance

### Phase 0: Discovery (no code)
- Fill the Section 6 table and choose Option A or B. List what the host already has for deals, calendar, notifications, queue, storage and Instagram.
- **Done when** the owner has approved the mapping and the answers to Section 14.

### Phase 1: Engine and data
- Port `src/lib/core` and its tests unchanged. Port the server pipeline behind adapters. Create the tables. Seed the model registry.
- Port the test suite (`tests/`, about 190 tests, including `tests/support/fake-provider.ts`, a fake video provider so tests never spend credits).
- **Done when** the core and pipeline tests pass in the host against the host database, using the fake provider.

### Phase 2: Library tagging
- Tag Library photos in the background; build crops and thumbnails; show area, usable status, consent and rights; requested shots checklist.
- **Done when** uploading 6 photos from 4 areas makes the business eligible, and a photo with a customer's face cannot be used without consent.

### Phase 3: Manual video in Create
- Create > Video with the three choices, Suggest a topic, the plan screen, shot editing, approval, progress, the ready screen, captions and feedback.
- **Done when** a real video is made from real photos with live keys: plan approved, every scene rendered, voice and music present, technical check passed, cost recorded, and no fact in the video that is not in the business details.

### Phase 4: Posting
- Use the host's Instagram connection; final checks; publish queue; posting results; Reconnect and Retry.
- **Done when** a video posts as a Reel with the AI label to a test professional account, and a failed post can be retried without re-rendering.

### Phase 5: Weekly posts
- Video inside the host's weekly plan (or the engine scheduler), settings, Coming up, This week, Needs you, steer, holidays and events.
- **Done when** with `PRE_PRODUCTION=false` a business on Review first gets one video a week at its slot in its time zone, Pause holds it, Off cancels it, and an owner-fixable problem shows in Needs you and recovers after the fix.

### Phase 6: Editor, Ask Rample, notifications, staff tools
- Advanced editor and Ask Rample edits; host notifications and email; Review tab, model registry and ops in the host admin.
- **Done when** changing only the caption style re-assembles without new video cost, redoing one scene re-renders only that scene, and staff can see and resolve a failed video.

### Phase 7: Launch
- Keys set; `PRE_PRODUCTION=false`; decide `VISUAL_QA`; worker running; alerts on tick errors; provider balances monitored.
- **Done when** a week of real automatic videos has posted for a pilot business with no staff intervention.

---

## 13. Roadmap: ideas from the team's notes that are not built yet

From the BAXA meeting notes (October to November 2026). None of these exist in the source; build them after the integration if the owner wants them.

1. **Style sliders** for professionalism, realism, virality, charm and humor, feeding the brief and model choice.
2. **Text-only videos:** describe scenes in words when the owner has few photos (would need image generation or stock, which conflicts with "present only what the business has"; decide first).
3. **Use the owner's own video clips** from the Library (the host Library already accepts videos up to 10 minutes): cut real footage into scenes, or use a clip as a motion reference.
4. **A filming checklist** for each ad cycle (for example 5 short clips to record), the "trendjacking" idea.
5. **Risk levels per shot** (low, medium, high, from the team's shot tests) with a "this may not look right" acknowledgment before a high-risk shot, instead of only steering Claude away from them.
6. **AI avatars or a recurring face/mascot** for the business.
7. **Quality choice** (High or Medium, 720p or 1080p) with a credit count on the Make button, as in the team's mockup.
8. **Trend triggers** from local signals: weather, local trends and competitor activity, with a "Trend Alert: we planned a post for you" notification. The host's **Competitors** page could feed this.
9. **Trend scraping** of popular posts for style.
10. **Engagement metrics** for posted videos on the host's **Analytics** page (`post_insights` table exists, unused).
11. **More platforms:** Facebook Reels, TikTok, YouTube Shorts, LinkedIn video, Google Business (check video support).
12. **Learning from feedback:** use thumbs, stars and reasons to adjust model routing and prompts (the team's "RLHF" idea). Today feedback only affects idea scoring weight.
13. **Human review service** (an outsourced checker queue, possibly a swipe-style review screen).
14. **Automatic model updates** from public video benchmarks.
15. **Bias checks** in prompts.

---

## 14. Open questions for the owner

1. **Pricing:** are videos charged in Rample credits? How many per video, and does a plan include a monthly number of videos? (The team's mockup showed about 130 credits for a High quality 1080p video.)
2. **Platforms at launch:** Instagram Reels only (built and tested), or also Facebook, LinkedIn, Google Business?
3. **Visual check:** the team's 11/13 notes asked to remove the automatic Claude vision check and rely on people reviewing in the app. It is on by default (`VISUAL_QA`). It catches warped faces, hands and text but costs Claude calls and re-renders. Keep, make optional per business, or remove?
4. **Library sources:** may videos use "From your website" photos? "Made by Rample AI" images? (Recommended: website yes, AI-made no.)
5. **Weekly plan ownership:** does the host's weekly planner decide when a video is made (recommended), or does the video engine keep its own schedule?
6. **Defaults for new businesses:** automation Off, Review first or Auto-post? Videos per week? (Source default: Off until the owner chooses; 1 per week.)
7. **Staff review:** who on the Rample team handles the Review tab, and what is the response time?
8. **Provider accounts:** Rample's own Higgsfield, Pika, ElevenLabs, Anthropic and Meta app accounts and keys, and who watches the balances.
9. **Voice:** which ElevenLabs voices are offered (the source has a vetted list), and is a business allowed to clone its own voice?
10. **Music licensing:** keep the starter tracks (original, shipped in `assets/music`), add licensed tracks, and allow owner uploads (the owner confirms rights)?

---

## 15. Glossary

- **Brief:** the structured goal of one video (offer, audience, hook idea, call to action).
- **Storyboard / plan:** the ordered scenes with photos, motion, voiceover and text; versioned.
- **Scene / shot:** one photo animated by one model for 1 to 8 seconds.
- **Hook:** scene 1, 3 seconds or less, leads with the offer or the strongest visual.
- **Treatment:** `animate` (AI video) or `end_card` (logo and call to action).
- **Routing:** choosing the video model for each scene.
- **Policy approval:** the automatic equivalent of the owner tapping Approve, valid until settings change.
- **Review first / Auto-post:** automatic mode that waits for one-tap approval / posts by itself.
- **Steer:** a time-boxed instruction for what automatic videos should talk about.
- **Details only:** the default text mode, showing only verified business details on screen.
- **Tick:** one pass of the background job runner.

---

## 16. Where to look in the source

| Question | File |
| --- | --- |
| Every limit and vocabulary | `src/lib/core/vocab.ts` |
| Every Claude prompt | `src/lib/server/ai/prompts.ts` |
| Claude calls and output schemas | `src/lib/server/ai/index.ts`, `src/lib/core/schemas.ts` |
| Brief, storyboard, revisions, approval | `src/lib/server/pipeline/storyboard.ts` |
| Model routing rules | `src/lib/core/router-rules.ts` |
| Provider adapters and request templates | `src/lib/server/providers/index.ts`, `model_registry.request_config` |
| Render queue, polling, fallbacks | `src/lib/server/pipeline/render.ts` |
| Visual check | `src/lib/server/pipeline/qa.ts`, `src/lib/core/visual-qa.ts` |
| Assembly | `src/lib/server/pipeline/assemble.ts`, `src/lib/server/media/assembly.ts` |
| Voice | `src/lib/server/voice/` |
| Music | `src/lib/server/music.ts`, `src/lib/core/music.ts` |
| Ideas, Suggest ideas, steer | `src/lib/server/pipeline/concepts.ts`, `src/lib/core/ideation.ts` |
| Automatic mode | `src/lib/server/pipeline/automation.ts`, `src/lib/core/automation-rules.ts`, `src/lib/core/schedule.ts` |
| Posting | `src/lib/server/pipeline/publish.ts`, `src/lib/server/social/instagram.ts` |
| Editor and Ask Rample | `src/lib/server/pipeline/editor.ts`, `src/components/AskRample.tsx` |
| Costs | `src/lib/server/usage.ts` |
| Background jobs | `src/lib/server/jobs.ts`, `src/lib/server/drive.ts` |
| Schema | `db/migrations/` |
| Tests | `tests/` (`npm test`), harnesses in `scripts/` |
