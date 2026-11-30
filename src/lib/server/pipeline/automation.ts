// Automatic Mode (PRD v3 Section 7; PRD v4 AM4-1 to AM4-5, AM4-7, AM4-18).
// FR-31.x ids from v3 are kept; AM4-n marks v4 requirements.
import { consentCovers, HELD_OFF_REASON, retryPlan, runEligibility, skipInfo, type SkipCategory } from "../../core/automation-rules";
import { leadHoursFrom, nextRunPlan, effectiveSlots, intervalHours, isValidTimezone, parseSlots, targetSlotFor, type PostSlot, type ScheduleInput } from "../../core/schedule";
import { LIMITS } from "../../core/vocab";
import { audit, logCheck, notify } from "../audit";
import { config } from "../config";
import { json, maybe, newId, one, q, UserError } from "../db";
import { getBusiness, getLibraryStatus, liveConnection, registryMeta, type Business } from "../repo";
import { ConceptFailure, selectConceptForRun, conceptToBrief, briefFactProblems } from "./concepts";
import { requeueHeld } from "./publish";
import { cancelQueuedJobs, startRender } from "./render";
import { ensureTestConnection } from "./social";
import { generateStoryboard, ValidationFailure, type Version } from "./storyboard";

export interface Run {
  id: string;
  business_id: string;
  setting: "review_first" | "auto_post";
  status: "pending" | "scheduled" | "running" | "retrying" | "awaiting_plan" | "done";
  outcome: string | null;
  skip_reason: string | null;
  skip_code: string | null;
  project_id: string | null;
  credits_spent: number;
  attempt: number;
  target_post_at: Date | null;
  trigger: string;
  created_at: Date;
  updated_at: Date;
}

/** Runs that are still going: preparing (running), in production waiting to post (scheduled), or waiting for the owner's plan approval. */
export const LIVE_RUN_STATUSES = ["running", "scheduled", "retrying", "awaiting_plan"] as const;

// ---------------------------------------------------------------- schedule (AM4-4, AM4-7)

/** The measured 90th percentile of (run start to final video ready) once there are 10 completed runs. */
export async function measuredLeadHours(businessId: string): Promise<number> {
  const rows = await q<{ h: number }>(
    `SELECT EXTRACT(EPOCH FROM (MIN(f.created_at) - r.created_at)) / 3600 AS h
     FROM automation_runs r JOIN projects p ON p.run_id = r.id JOIN final_videos f ON f.project_id = p.id
     WHERE r.business_id = $1 AND f.technical_check_status IN ('passed', 'person_approved')
     GROUP BY r.id, r.created_at ORDER BY r.created_at DESC LIMIT 50`,
    [businessId],
  );
  return leadHoursFrom(rows.map((r) => Number(r.h)));
}

export async function scheduleFor(b: Business): Promise<ScheduleInput> {
  return {
    slots: effectiveSlots(b.post_slots, b.weekly_video_cap),
    timezone: isValidTimezone(b.timezone) ? b.timezone : "America/Chicago",
    cap: b.weekly_video_cap,
    leadHours: await measuredLeadHours(b.id),
  };
}

/** The next time the scheduler should start a run for this business, after `from`. */
export async function nextScheduledRun(b: Business, from: Date): Promise<{ runAt: Date; targetPostAt: Date | null }> {
  return nextRunPlan(from, await scheduleFor(b));
}

async function setNextRun(businessId: string, runAt: Date | null, retry: { count: number; kind: SkipCategory | null } = { count: 0, kind: null }) {
  await q("UPDATE business_profiles SET next_run_at = $2, retry_count = $3, retry_kind = $4 WHERE id = $1", [businessId, runAt, retry.count, retry.kind]);
}

// ---------------------------------------------------------------- run lifecycle

async function getRun(id: string): Promise<Run> {
  return one<Run>("SELECT * FROM automation_runs WHERE id = $1", [id]);
}

/** startRun updates updated_at at each stage, so the sweeper can tell a stuck run from a slow one. */
async function touch(runId: string, now: Date) {
  await q("UPDATE automation_runs SET updated_at = GREATEST(updated_at, $2::timestamptz) WHERE id = $1", [runId, now]);
}

/**
 * Ends a run that did not start a video and writes the real next date (AM4-3):
 * owner-fixable skips retry at +1 h, +6 h, +24 h; others retry once after 1 h;
 * limits wait until they clear; then the run advances to the next slot.
 */
async function endWithoutVideo(run: Run, code: string, message: string, now: Date, opts: { outcome?: "skipped" | "error"; limitClearsAt?: Date | null } = {}): Promise<Run> {
  const info = skipInfo(code);
  const outcome = opts.outcome ?? "skipped";
  await q("UPDATE automation_runs SET status = 'done', outcome = $2, skip_code = $3, skip_reason = $4, finished_at = $5, updated_at = $5 WHERE id = $1", [
    run.id, outcome, code, `${code}: ${message}`.slice(0, 1000), now,
  ]);
  await logCheck({ runId: run.id }, code, false, message.slice(0, 1000));
  await audit("scheduler", outcome === "error" ? "run.error" : "run.skipped", "automation_run", run.id, { code, message: message.slice(0, 500) });
  if (run.trigger === "schedule" || run.trigger === "retry") {
    const b = await getBusiness(run.business_id);
    const next = await nextScheduledRun(b, now);
    const sameKind = b.retry_kind === info.category;
    const plan = retryPlan(info.category, sameKind ? b.retry_count : 0, now, { nextSlotRunAt: next.runAt, limitClearsAt: opts.limitClearsAt ?? null });
    if (b.automatic_mode_setting !== "off") await setNextRun(run.business_id, plan.runAt, { count: plan.retryCount, kind: plan.retryKind });
    if (plan.notify) {
      const kind = info.category === "owner_fixable" ? "run_skipped" : "run_failed";
      await notify(run.business_id, kind, `${info.message}${plan.gaveUp ? " The next video is planned for the next posting slot." : ""}`, info.link);
    }
  } else if (info.category === "owner_fixable") {
    // An owner's own click gets the reason straight away.
    await notify(run.business_id, "run_skipped", info.message, info.link);
  }
  return getRun(run.id);
}

/**
 * One automatic run: eligibility, concept, brief, storyboard, policy approval,
 * render. Any thrown error is caught and treated as not owner-fixable.
 */
export async function startRun(businessId: string, now = new Date(), opts: { isRedo?: boolean; trigger?: "schedule" | "retry" | "owner" | "test" | "redo" } = {}): Promise<Run | null> {
  const b = await getBusiness(businessId);
  if (b.automatic_mode_setting === "off") return null;
  const trigger = opts.trigger ?? (opts.isRedo ? "redo" : b.retry_count > 0 ? "retry" : "schedule");
  const sched = await scheduleFor(b);
  // Pre-production test runs post as soon as they are ready.
  const target = config.preProduction ? null : targetSlotFor(now, sched);
  const runId = newId("run_");
  await q(
    "INSERT INTO automation_runs (id, business_id, scheduled_for, setting, status, is_redo, attempt, trigger, target_post_at, created_at, updated_at) VALUES ($1,$2,$3,$4,'running',$5,$6,$7,$8,$3,$3)",
    [runId, businessId, now, b.automatic_mode_setting, Boolean(opts.isRedo), b.retry_count, trigger, target],
  );
  const run = await getRun(runId);
  try {
    return await runStages(run, b, now);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await q("UPDATE projects SET status = 'failed', failure_reason = $2 WHERE run_id = $1 AND status IN ('brief','storyboard')", [runId, msg.slice(0, 500)]);
    return endWithoutVideo(run, "error", msg.slice(0, 500), now, { outcome: "error" });
  }
}

async function runStages(run: Run, b: Business, now: Date): Promise<Run> {
  const businessId = b.id;
  // Eligibility (FR-31.8). Pre-production test mode drops every gate except pause and the photo library.
  const test = config.preProduction;
  if (test) await ensureTestConnection(businessId);
  const lib = await getLibraryStatus(businessId);
  const conn = await liveConnection(businessId);
  // A rolling week less 6 hours, so runs at the same weekly slot a few minutes apart never block each other.
  const { WEEK_WINDOW_MS } = await import("./publish");
  const weekStart = new Date(now.getTime() - WEEK_WINDOW_MS);
  const weekRuns = await q<{ created_at: Date }>(
    `SELECT created_at FROM automation_runs WHERE business_id = $1 AND id <> $2 AND created_at >= $3
       AND project_id IS NOT NULL AND COALESCE(outcome, '') NOT IN ('skipped', 'rejected', 'expired', 'cancelled', 'error') ORDER BY created_at`,
    [businessId, run.id, weekStart],
  );
  const lastPost = await maybe<{ published_at: Date }>(
    `SELECT pj.published_at FROM publish_jobs pj JOIN final_videos f ON f.id = pj.final_video_id JOIN projects p ON p.id = f.project_id
     WHERE p.business_id = $1 AND p.origin = 'auto' AND pj.status = 'published' ORDER BY pj.published_at DESC LIMIT 1`,
    [businessId],
  );
  const elig = runEligibility({
    setting: b.automatic_mode_setting,
    consentSetting: test ? b.automatic_mode_setting : b.auto_consent_setting,
    paused: b.paused,
    libraryOk: lib.meetsMinimum,
    connectionOk: test || Boolean(conn && conn.status === "connected"),
    runsThisWeek: test ? 0 : weekRuns.length,
    weeklyCap: b.weekly_video_cap,
    hoursSinceLastAutoPost: test ? null : lastPost ? (now.getTime() - new Date(lastPost.published_at).getTime()) / 3_600_000 : null,
  });
  await q("UPDATE automation_runs SET eligibility = $2, updated_at = $3 WHERE id = $1", [run.id, json(elig), now]);
  if (!elig.eligible) {
    // The first reason decides the category; limits wait until they clear.
    const first = elig.reasons[0];
    let clears: Date | null = null;
    if (first.code === "weekly_cap" && weekRuns.length) clears = new Date(new Date(weekRuns[weekRuns.length - b.weekly_video_cap]?.created_at ?? weekRuns[0].created_at).getTime() + WEEK_WINDOW_MS);
    if (first.code === "min_gap" && lastPost) clears = new Date(new Date(lastPost.published_at).getTime() + LIMITS.minHoursBetweenAutoPosts * 3_600_000);
    return endWithoutVideo(run, first.code, elig.reasons.map((r) => r.message).join("; "), now, { limitClearsAt: clears });
  }
  if (b.automatic_mode_setting === "auto_post") {
    const meta = await registryMeta();
    // Only Rample's own off switches send a run to Review first.
    if (b.autopost_revoked || !meta.autopost_global_enabled) {
      await q("UPDATE automation_runs SET setting = 'review_first' WHERE id = $1", [run.id]);
      run.setting = "review_first";
    }
  }

  // Concept: 4 candidates, scored in code; Claude only breaks close ties (AM4-17).
  let picked;
  try {
    picked = await selectConceptForRun({ businessId, runId: run.id, now, postAt: run.target_post_at });
  } catch (e) {
    const msg = e instanceof ConceptFailure ? `no valid concept (${e.message.slice(0, 300)})` : String(e).slice(0, 300);
    return endWithoutVideo(run, "concept", msg, now);
  }
  await touch(run.id, now);
  const brief = await conceptToBrief(picked.concept, { postAt: run.target_post_at });
  // AM4-14: the brief's facts are checked before the storyboard; a failure skips the run.
  const briefProblems = await briefFactProblems(businessId, brief, run.target_post_at ?? now);
  if (briefProblems) return endWithoutVideo(run, "brief_facts", briefProblems, now);
  const projectId = newId("proj_");
  await q(
    "INSERT INTO projects (id, business_id, title, original_prompt, improved_brief, origin, run_id, concept_id, status, idea_context) VALUES ($1,$2,$3,'',$4,'auto',$5,$6,'brief',$7)",
    [projectId, businessId, picked.concept.goal.slice(0, 80), json(brief), run.id, picked.concept.id, json(picked.context)],
  );
  await q("UPDATE automation_runs SET project_id = $2, updated_at = $3 WHERE id = $1", [run.id, projectId, now]);
  await q("UPDATE concepts SET project_id = $2 WHERE id = $1", [picked.concept.id, projectId]);

  // Storyboard, routing, and the fact validator (one regeneration, then skip).
  let version: Version;
  try {
    version = await generateStoryboard(projectId, "automation");
  } catch (e) {
    const msg = e instanceof ValidationFailure ? e.errors.join(" ").slice(0, 500) : String(e).slice(0, 500);
    await q("UPDATE projects SET status = 'failed', failure_reason = $2 WHERE id = $1", [projectId, msg]);
    return endWithoutVideo(run, "validator", msg, now);
  }
  await touch(run.id, now);

  // The setting may have changed while the storyboard was written (AM4-1).
  const fresh = await getBusiness(businessId);
  if (fresh.automatic_mode_setting === "off") {
    await q("UPDATE automation_runs SET status = 'done', outcome = 'cancelled', finished_at = $2, updated_at = $2 WHERE id = $1", [run.id, now]);
    return getRun(run.id);
  }
  if (run.setting === "auto_post" && fresh.automatic_mode_setting === "review_first") {
    await q("UPDATE automation_runs SET setting = 'review_first' WHERE id = $1", [run.id]);
    run.setting = "review_first";
  }

  // Policy approval from the owner's opt-in and setting at this moment (FR-31.14), valid 7 days.
  const paId = newId("pa_");
  await q("INSERT INTO policy_approvals (id, business_id, run_id, setting, budget_remaining, valid_until) VALUES ($1,$2,$3,$4,0,$5)", [
    paId, businessId, run.id, run.setting, new Date(now.getTime() + 7 * 86_400_000),
  ]);
  const nextPlan = await nextScheduledRun(fresh, run.target_post_at ?? now);
  if (fresh.plan_approval_required) {
    // AM4-18: stop after the plan (Claude cost only, no provider credits); the owner approves it.
    await q("UPDATE storyboard_versions SET policy_approval_id = $2 WHERE id = $1", [version.id, paId]);
    await q("UPDATE automation_runs SET status = 'awaiting_plan', updated_at = $2 WHERE id = $1", [run.id, now]);
    await setNextRun(businessId, nextPlan.runAt);
    await notify(businessId, "plan_ready", "Your next automatic video's plan is ready. Approve it to start rendering.", `/projects/${projectId}`);
    return getRun(run.id);
  }
  await q("UPDATE storyboard_versions SET state = 'approved', approval_type = 'policy', approved_at = $3, policy_approval_id = $2 WHERE id = $1", [version.id, paId, now]);
  await audit("scheduler", "storyboard.approved", "storyboard_version", version.id, { approval_type: "policy", policy_approval_id: paId });
  await startRender(version.id, "scheduler", now);
  // Started: the real next date is the next slot after this run's slot (AM4-3).
  await q("UPDATE automation_runs SET status = 'scheduled', updated_at = $2 WHERE id = $1 AND status = 'running'", [run.id, now]);
  if (run.trigger !== "redo") await setNextRun(businessId, nextPlan.runAt);
  return getRun(run.id);
}

/**
 * Starts one run per due business (FR-31.7). A business is claimed with a short
 * lease (30 minutes) by an atomic conditional update, so two ticks never start
 * the same business; the real next date is written when the run ends (AM4-3).
 */
export async function schedulerTick(now = new Date()): Promise<number> {
  // Businesses switched on before v4 have no date yet: plan one, never run at once (AM4-5).
  for (const b of await q<{ id: string }>("SELECT id FROM business_profiles WHERE automatic_mode_setting <> 'off' AND next_run_at IS NULL")) {
    const biz = await getBusiness(b.id);
    await setNextRun(b.id, (await nextScheduledRun(biz, now)).runAt);
  }
  const due = await q<{ id: string }>("SELECT id FROM business_profiles WHERE automatic_mode_setting <> 'off' AND next_run_at <= $1 ORDER BY next_run_at", [now]);
  let started = 0;
  for (const d of due) {
    const lease = new Date(now.getTime() + LIMITS.runLeaseMinutes * 60_000);
    const claimed = await q("UPDATE business_profiles SET next_run_at = $2 WHERE id = $1 AND automatic_mode_setting <> 'off' AND next_run_at <= $3 RETURNING id", [d.id, lease, now]);
    if (!claimed.length) continue;
    try {
      await startRun(d.id, now);
      started++;
    } catch (e) {
      // startRun catches its own errors; this only fires if the database itself failed.
      await audit("scheduler", "run.error", "business", d.id, { error: String(e).slice(0, 500) });
    }
  }
  return started;
}

/**
 * AM4-3: a run left in "running" (a crash between the INSERT and the end of
 * startRun) is marked errored after 30 minutes and the business is re-queued
 * through the retry ladder.
 */
export async function sweepStuckRuns(now = new Date()): Promise<number> {
  const stuck = await q<Run>("SELECT * FROM automation_runs WHERE status = 'running' AND updated_at < $1", [new Date(now.getTime() - LIMITS.stuckRunMinutes * 60_000)]);
  for (const r of stuck) {
    const claimed = await q("UPDATE automation_runs SET status = 'retrying' WHERE id = $1 AND status = 'running' RETURNING id", [r.id]);
    if (!claimed.length) continue;
    await q("UPDATE projects SET status = 'failed', failure_reason = 'The automatic run stopped before it finished' WHERE run_id = $1 AND status IN ('brief','storyboard')", [r.id]);
    await endWithoutVideo({ ...r, trigger: r.trigger === "redo" ? "redo" : "schedule" }, "stuck", `the run stopped during preparation (last update ${new Date(r.updated_at).toISOString()})`, now, { outcome: "error" });
  }
  return stuck.length;
}

/** FR-31.20 and Q2: Review-first and held-because-off videos not acted on expire after 7 days. */
export async function expireAwaiting(now = new Date()): Promise<number> {
  const rows = await q<{ id: string; project_id: string }>(
    "UPDATE final_videos SET publish_state = 'expired' WHERE publish_state IN ('awaiting_approval', 'held') AND expires_at IS NOT NULL AND expires_at <= $1 RETURNING id, project_id",
    [now],
  );
  for (const r of rows) {
    await q("UPDATE automation_runs SET outcome = 'expired', status = 'done', finished_at = $2 WHERE project_id = $1 AND COALESCE(outcome, '') <> 'cancelled'", [r.project_id, now]);
    await q("UPDATE publish_jobs SET status = 'failed', error = 'expired' WHERE final_video_id = $1 AND status = 'held'", [r.id]);
  }
  return rows.length;
}

// ---------------------------------------------------------------- policy approvals (AM4-2)

/**
 * Invalidates the policy approvals of every run still in flight. Called on a
 * change of setting, a change of weekly cap, Auto-post revoked by Ops and
 * Auto-post globally disabled; never on pause or resume.
 */
export async function invalidatePolicies(businessId: string | null, reason: string, now = new Date()): Promise<number> {
  const rows = await q(
    `UPDATE policy_approvals pa SET invalidated_at = $3, invalidated_reason = $2 FROM automation_runs r
     WHERE pa.run_id = r.id AND ($1::text IS NULL OR pa.business_id = $1) AND pa.invalidated_at IS NULL
       AND r.status IN ('running', 'scheduled', 'retrying', 'awaiting_plan') AND r.outcome IS NULL RETURNING pa.id`,
    [businessId, reason, now],
  );
  return rows.length;
}

/** Valid when not invalidated and valid_until is still ahead. Manual and Suggested videos have no policy approval. */
export async function policyStatus(policyApprovalId: string | null, now = new Date()): Promise<{ valid: boolean; reason: string }> {
  if (!policyApprovalId) return { valid: false, reason: "no policy approval" };
  const pa = await maybe<{ valid_until: Date; invalidated_at: Date | null; invalidated_reason: string | null }>("SELECT * FROM policy_approvals WHERE id = $1", [policyApprovalId]);
  if (!pa) return { valid: false, reason: "the policy approval is missing" };
  if (pa.invalidated_at) return { valid: false, reason: `the automatic approval was withdrawn because ${pa.invalidated_reason ?? "the settings changed"}` };
  if (new Date(pa.valid_until).getTime() <= now.getTime()) return { valid: false, reason: "the automatic approval expired after 7 days" };
  return { valid: true, reason: "policy approval valid" };
}

// ---------------------------------------------------------------- owner settings

/** AM4-1: Off cancels runs in flight, cancels queued provider jobs and holds anything waiting to post. */
async function cancelInFlight(businessId: string, actor: string, now: Date) {
  const runs = await q<{ id: string; project_id: string | null }>(
    `UPDATE automation_runs SET status = 'done', outcome = 'cancelled', finished_at = $2, updated_at = $2
     WHERE business_id = $1 AND status IN ('running', 'scheduled', 'retrying', 'awaiting_plan') AND outcome IS NULL RETURNING id, project_id`,
    [businessId, now],
  );
  for (const r of runs) {
    // Q1: jobs already submitted finish (credits are spent either way); queued ones are cancelled.
    if (r.project_id) await cancelQueuedJobs(r.project_id);
  }
  const held = await q<{ id: string }>(
    `UPDATE final_videos f SET publish_state = 'held', held_reason = $2, expires_at = COALESCE(f.expires_at, $3)
     FROM projects p WHERE p.id = f.project_id AND p.business_id = $1 AND p.origin = 'auto' AND f.publish_state IN ('awaiting_approval', 'approved') RETURNING f.id`,
    [businessId, HELD_OFF_REASON, new Date(now.getTime() + LIMITS.reviewFirstExpiryDays * 86_400_000)],
  );
  await q(
    `UPDATE publish_jobs pj SET status = 'held', error = $2 FROM final_videos f JOIN projects p ON p.id = f.project_id
     WHERE pj.final_video_id = f.id AND p.business_id = $1 AND p.origin = 'auto' AND pj.status = 'queued' AND pj.platform_post_id IS NULL`,
    [businessId, HELD_OFF_REASON],
  );
  if (runs.length || held.length) await audit(actor, "automation.cancelled_in_flight", "business", businessId, { runs: runs.map((r) => r.id), held: held.map((h) => h.id) });
}

/** AM4-1: switching Auto-post to Review first holds queued automatic posts for the owner's thumbs up. */
async function downgradeQueued(businessId: string, now: Date) {
  const jobs = await q<{ id: string; final_video_id: string }>(
    `UPDATE publish_jobs pj SET status = 'held', error = 'Automatic Mode was switched to Review first' FROM final_videos f JOIN projects p ON p.id = f.project_id
     WHERE pj.final_video_id = f.id AND p.business_id = $1 AND p.origin = 'auto' AND pj.status = 'queued' AND pj.platform_post_id IS NULL RETURNING pj.id, pj.final_video_id`,
    [businessId],
  );
  for (const j of jobs) {
    await q("UPDATE final_videos SET publish_state = 'awaiting_approval', held_reason = $2, expires_at = $3 WHERE id = $1", [
      j.final_video_id, "Automatic Mode was switched to Review first: give it a thumbs up to post", new Date(now.getTime() + LIMITS.reviewFirstExpiryDays * 86_400_000),
    ]);
  }
}

/** AM4-3: saving settings or adding photos makes a business with an owner-fixable retry due again at once. */
export async function dueAgainIfOwnerFixable(businessId: string, now = new Date()): Promise<void> {
  await q("UPDATE business_profiles SET next_run_at = $2 WHERE id = $1 AND retry_kind = 'owner_fixable' AND automatic_mode_setting <> 'off'", [businessId, now]);
}

export interface AutomationSettingsInput {
  setting: "off" | "review_first" | "auto_post";
  weeklyCap: number;
  consentConfirmed: boolean;
  timezone?: string;
  /** [] = the defaults for the cap; "asap" = no slots, post when ready. */
  slots?: PostSlot[] | "asap";
  planApprovalRequired?: boolean;
}

/**
 * FR-31.1 to FR-31.5, AM4-1, AM4-2, AM4-5, AM4-7. Enabling Automatic Mode never
 * starts a run at once: the first run is planned for the next slot (or
 * now + interval(cap)). Changes invalidate policy approvals of runs in flight.
 */
export async function updateAutomationSettings(businessId: string, actor: string, input: AutomationSettingsInput, now = new Date()): Promise<void> {
  const b = await getBusiness(businessId);
  if (!["off", "review_first", "auto_post"].includes(input.setting)) throw new UserError("Unknown setting.");
  if (!(Number.isInteger(input.weeklyCap) && input.weeklyCap >= 1 && input.weeklyCap <= 3)) throw new UserError("Choose 1 to 3 videos per week.");
  const tz = input.timezone ?? b.timezone;
  if (!isValidTimezone(tz)) throw new UserError("Choose a valid time zone.");
  const slots: PostSlot[] | "asap" = input.slots ?? (b.post_slots === "asap" ? "asap" : parseSlots(b.post_slots));
  if (slots !== "asap" && slots.length && slots.length !== input.weeklyCap) throw new UserError(`Pick ${input.weeklyCap} posting time${input.weeklyCap === 1 ? "" : "s"}, one for each video per week.`);
  if (input.setting === "auto_post") {
    const meta = await registryMeta();
    if (b.autopost_revoked || !meta.autopost_global_enabled) throw new UserError("Auto-post is currently switched off by Rample for this account.");
  }
  if (input.setting !== "off" && config.preProduction) {
    await ensureTestConnection(businessId);
    input = { ...input, consentConfirmed: true };
  } else if (input.setting !== "off") {
    const conn = await liveConnection(businessId);
    if (!conn || conn.status !== "connected") throw new UserError("Connect Instagram first.");
    if (!input.consentConfirmed && !consentCovers(b.auto_consent_setting, input.setting)) throw new UserError("Please confirm the consent screen.");
  }
  const settingChanged = input.setting !== b.automatic_mode_setting;
  const capChanged = input.weeklyCap !== b.weekly_video_cap;
  const scheduleChanged = capChanged || tz !== b.timezone || JSON.stringify(slots) !== JSON.stringify(b.post_slots === "asap" ? "asap" : parseSlots(b.post_slots));
  await q(
    `UPDATE business_profiles SET automatic_mode_setting = $2, weekly_video_cap = $3, timezone = $4, post_slots = $5,
       plan_approval_required = $6,
       auto_consent_setting = CASE WHEN $7 THEN $2 ELSE auto_consent_setting END,
       auto_consent_at = CASE WHEN $7 THEN $8::timestamptz ELSE auto_consent_at END,
       settings_version = settings_version + CASE WHEN $9 THEN 1 ELSE 0 END,
       updated_at = $8
     WHERE id = $1`,
    [businessId, input.setting, input.weeklyCap, tz, json(slots), input.planApprovalRequired ?? b.plan_approval_required, input.setting !== "off" && input.consentConfirmed, now, settingChanged || capChanged],
  );
  const after = await getBusiness(businessId);
  if (input.setting === "off") {
    await setNextRun(businessId, null);
    if (b.automatic_mode_setting !== "off") await cancelInFlight(businessId, actor, now);
  } else if (b.automatic_mode_setting === "off" || scheduleChanged) {
    // AM4-5: the next scheduled slot, never now().
    await setNextRun(businessId, (await nextScheduledRun(after, now)).runAt);
  } else {
    await dueAgainIfOwnerFixable(businessId, now);
  }
  if (b.automatic_mode_setting === "auto_post" && input.setting === "review_first") await downgradeQueued(businessId, now);
  if (settingChanged || capChanged) {
    const why = settingChanged ? `the Automatic Mode setting changed to ${input.setting.replace(/_/g, " ")}` : `the weekly cap changed to ${input.weeklyCap}`;
    await invalidatePolicies(businessId, why, now);
  }
  await audit(actor, "automation.settings_changed", "business", businessId, { ...input, timezone: tz, slots });
}

export async function setPaused(businessId: string, actor: string, paused: boolean): Promise<void> {
  // Pause and resume do not invalidate policy approvals: pause already holds posts and resume re-queues them.
  await q("UPDATE business_profiles SET paused = $2, settings_version = settings_version + 1, updated_at = now() WHERE id = $1", [businessId, paused]);
  if (!paused) await requeueHeld(businessId);
  else
    await q(
      `UPDATE publish_jobs pj SET status = 'held', error = 'Automatic Mode is paused' FROM final_videos f JOIN projects p ON p.id = f.project_id
       WHERE pj.final_video_id = f.id AND p.business_id = $1 AND p.origin = 'auto' AND pj.status = 'queued' AND pj.platform_post_id IS NULL`,
      [businessId],
    );
  await audit(actor, paused ? "automation.paused" : "automation.resumed", "business", businessId);
}

/** Pre-production: start an automatic run right now (any number of times), ignoring the schedule. */
export async function runNowForTesting(businessId: string, actor: string): Promise<Run> {
  if (!config.preProduction) throw new UserError("Run-now is only available in pre-production test mode.");
  const b = await getBusiness(businessId);
  if (b.automatic_mode_setting === "off") throw new UserError("Choose Review first or Auto-post and save before running.");
  if (b.paused) throw new UserError("Automatic Mode is paused. Resume it first.");
  await audit(actor, "automation.run_now", "business", businessId);
  const run = await startRun(businessId, new Date(), { trigger: "test" });
  if (!run) throw new UserError("Automatic Mode is off.");
  return run;
}

/**
 * AM4-5: "Make my first video now", available in production. Runs startRun
 * once, subject to every eligibility rule, and is audited.
 */
export async function makeVideoNow(businessId: string, actor: string, now = new Date()): Promise<Run> {
  const b = await getBusiness(businessId);
  if (b.automatic_mode_setting === "off") throw new UserError("Choose Review first or Auto-post and save first.");
  const live = await maybe("SELECT 1 FROM automation_runs WHERE business_id = $1 AND status = 'running'", [businessId]);
  if (live) throw new UserError("A video is already being prepared.");
  await audit(actor, "automation.make_video_now", "business", businessId);
  const run = await startRun(businessId, now, { trigger: "owner" });
  if (!run) throw new UserError("Automatic Mode is off.");
  return run;
}

/** AM4-18: the owner approves an automatic plan, which starts rendering. */
export async function approvePlan(projectId: string, businessId: string, actor: string, now = new Date()): Promise<void> {
  const run = await maybe<Run & { project_id: string }>("SELECT * FROM automation_runs WHERE project_id = $1 AND business_id = $2", [projectId, businessId]);
  if (!run || run.status !== "awaiting_plan") throw new UserError("This plan is not waiting for approval.");
  if (now.getTime() - new Date(run.created_at).getTime() > 3 * 86_400_000) throw new UserError("This plan expired after 3 days.");
  const v = await one<Version>("SELECT * FROM storyboard_versions WHERE project_id = $1 ORDER BY version DESC LIMIT 1", [projectId]);
  const pol = await policyStatus(v.policy_approval_id, now);
  if (!pol.valid) throw new UserError(`This plan can no longer be approved: ${pol.reason}.`);
  await q("UPDATE storyboard_versions SET state = 'approved', approval_type = 'policy', approved_at = $2 WHERE id = $1", [v.id, now]);
  await q("UPDATE automation_runs SET status = 'scheduled', updated_at = $2 WHERE id = $1", [run.id, now]);
  await audit(actor, "automation.plan_approved", "project", projectId);
  await startRender(v.id, actor, now);
}

/** AM4-18: plans not approved within 3 days expire and spend nothing. */
export async function expirePlans(now = new Date()): Promise<number> {
  const rows = await q("UPDATE automation_runs SET status = 'done', outcome = 'expired', finished_at = $1 WHERE status = 'awaiting_plan' AND created_at < $2 RETURNING id", [now, new Date(now.getTime() - 3 * 86_400_000)]);
  return rows.length;
}

/** Plain interval copy for the Marketing page ("Runs happen about every N days"). */
export function cadenceText(cap: number): string {
  const h = intervalHours(cap);
  return h >= 48 ? `about every ${Math.round((h / 24) * 10) / 10} days` : `about every ${Math.round(h)} hours`;
}

// ---------------------------------------------------------------- ops

export async function setAutopostRevoked(businessId: string, actor: string, revoked: boolean): Promise<void> {
  await q(
    `UPDATE business_profiles SET autopost_revoked = $2,
       automatic_mode_setting = CASE WHEN $2 AND automatic_mode_setting = 'auto_post' THEN 'review_first' ELSE automatic_mode_setting END,
       settings_version = settings_version + 1 WHERE id = $1`,
    [businessId, revoked],
  );
  if (revoked) await invalidatePolicies(businessId, "Rample switched Auto-post off for this account");
  await audit(actor, revoked ? "ops.autopost_revoked" : "ops.autopost_restored", "business", businessId);
}

export async function setAutopostGlobal(actor: string, enabled: boolean): Promise<void> {
  await q("UPDATE registry_meta SET autopost_global_enabled = $1 WHERE id = 1", [enabled]);
  // While off, every run is treated as Review first (see startRun); owner settings are kept.
  if (!enabled) await invalidatePolicies(null, "Rample switched Auto-post off for everyone");
  await audit(actor, enabled ? "ops.autopost_global_on" : "ops.autopost_global_off", "registry_meta", "1");
}
