// Automatic Mode (PRD Section 7; FR-31.1 to FR-31.8, FR-31.14, FR-31.20, FR-31.21, FR-31.24, FR-31.32).
import { consentCovers, runEligibility } from "../../core/automation-rules";
import { audit, logCheck, notify } from "../audit";
import { config } from "../config";
import { json, maybe, newId, one, q, UserError } from "../db";
import { budgetRemaining, getBusiness, getLibraryStatus, liveConnection, registryMeta } from "../repo";
import { ConceptFailure, conceptToBrief, generateConcepts } from "./concepts";
import { requeueHeld } from "./publish";
import { startRender } from "./render";
import { ensureTestConnection } from "./social";
import { generateStoryboard, ValidationFailure, type Version } from "./storyboard";

export interface Run {
  id: string;
  business_id: string;
  setting: "review_first" | "auto_post";
  status: string;
  outcome: string | null;
  skip_reason: string | null;
  project_id: string | null;
  credits_spent: number;
  created_at: Date;
}

async function skip(run: Run, code: string, message: string, ownerFixable: boolean) {
  await q("UPDATE automation_runs SET status = 'done', outcome = 'skipped', skip_reason = $2, finished_at = now() WHERE id = $1", [run.id, `${code}: ${message}`]);
  await logCheck({ runId: run.id }, code, false, message);
  await audit("scheduler", "run.skipped", "automation_run", run.id, { code, message });
  if (ownerFixable) await notify(run.business_id, "run_skipped", `A scheduled video was skipped: ${message}.`, code === "library" ? "/onboarding" : code === "budget" ? "/profile#spending" : "/marketing");
}

/** One scheduled run: eligibility, concept, storyboard, budget, policy approval, render. */
export async function startRun(businessId: string, now = new Date(), opts: { isRedo?: boolean } = {}): Promise<Run | null> {
  const b = await getBusiness(businessId);
  if (b.automatic_mode_setting === "off") return null;
  const runId = newId("run_");
  await q("INSERT INTO automation_runs (id, business_id, scheduled_for, setting, status, is_redo) VALUES ($1,$2,$3,$4,'running',$5)", [runId, businessId, now, b.automatic_mode_setting, Boolean(opts.isRedo)]);
  const run = await one<Run>("SELECT * FROM automation_runs WHERE id = $1", [runId]);

  // Eligibility (FR-31.8). Pre-production test mode drops every gate except pause and
  // the photo library (a video cannot be made without photos).
  const test = config.preProduction;
  if (test) await ensureTestConnection(businessId);
  const lib = await getLibraryStatus(businessId);
  const conn = await liveConnection(businessId);
  const remaining = await budgetRemaining(businessId, now);
  const weekRuns = await one<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM automation_runs WHERE business_id = $1 AND id <> $2 AND created_at >= $3
       AND project_id IS NOT NULL AND COALESCE(outcome, '') NOT IN ('skipped', 'rejected', 'expired')`,
    [businessId, runId, new Date(now.getTime() - 7 * 86_400_000)],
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
    runsThisWeek: test ? 0 : weekRuns.n,
    weeklyCap: b.weekly_video_cap,
    hoursSinceLastAutoPost: test ? null : lastPost ? (now.getTime() - new Date(lastPost.published_at).getTime()) / 3_600_000 : null,
  });
  await q("UPDATE automation_runs SET eligibility = $2 WHERE id = $1", [runId, json(elig)]);
  if (!elig.eligible) {
    const first = elig.reasons[0];
    await skip(run, first.code, elig.reasons.map((r) => r.message).join("; "), elig.reasons.some((r) => r.ownerFixable));
    return one<Run>("SELECT * FROM automation_runs WHERE id = $1", [runId]);
  }
  if (b.automatic_mode_setting === "auto_post") {
    const meta = await registryMeta();
    // Auto-post needs no earning period; only Rample's own off switches send a run to Review first.
    if (b.autopost_revoked || !meta.autopost_global_enabled) {
      await q("UPDATE automation_runs SET setting = 'review_first' WHERE id = $1", [runId]);
      run.setting = "review_first";
    }
  }

  // Concept (one regeneration inside generateConcepts).
  let concept;
  try {
    [concept] = await generateConcepts({ businessId, count: 1, source: "auto", runId, now });
  } catch (e) {
    await skip(run, "concept", e instanceof ConceptFailure ? `no valid concept (${e.message.slice(0, 300)})` : String(e).slice(0, 300), false);
    return one<Run>("SELECT * FROM automation_runs WHERE id = $1", [runId]);
  }
  const brief = await conceptToBrief(concept);
  const projectId = newId("proj_");
  await q(
    "INSERT INTO projects (id, business_id, title, original_prompt, improved_brief, origin, run_id, concept_id, status) VALUES ($1,$2,$3,'',$4,'auto',$5,$6,'brief')",
    [projectId, businessId, concept.goal.slice(0, 80), json(brief), runId, concept.id],
  );
  await q("UPDATE automation_runs SET project_id = $2 WHERE id = $1", [runId, projectId]);
  await q("UPDATE concepts SET project_id = $2 WHERE id = $1", [concept.id, projectId]);

  // Storyboard, routing, and the fact validator (one regeneration, then skip).
  let version: Version;
  try {
    version = await generateStoryboard(projectId, "automation");
  } catch (e) {
    const msg = e instanceof ValidationFailure ? e.errors.join(" ").slice(0, 500) : String(e).slice(0, 500);
    await q("UPDATE projects SET status = 'failed', failure_reason = $2 WHERE id = $1", [projectId, msg]);
    await skip(run, "validator", msg, false);
    return one<Run>("SELECT * FROM automation_runs WHERE id = $1", [runId]);
  }

  // Policy approval from the owner's opt-in, budget, and setting at this moment (FR-31.14).
  const fresh = await getBusiness(businessId);
  const paId = newId("pa_");
  await q(
    "INSERT INTO policy_approvals (id, business_id, run_id, setting, budget_remaining, settings_version, valid_until) VALUES ($1,$2,$3,$4,$5,$6, now() + interval '7 days')",
    [paId, businessId, runId, run.setting, remaining, fresh.settings_version],
  );
  await q("UPDATE storyboard_versions SET state = 'approved', approval_type = 'policy', approved_at = now(), policy_approval_id = $2 WHERE id = $1", [version.id, paId]);
  await audit("scheduler", "storyboard.approved", "storyboard_version", version.id, { approval_type: "policy", policy_approval_id: paId, estimated_credits: version.estimated_credits });
  await startRender(version.id, "scheduler");
  return one<Run>("SELECT * FROM automation_runs WHERE id = $1", [runId]);
}

/** Starts one run per eligible business at the configured cadence (FR-31.7). */
export async function schedulerTick(now = new Date()): Promise<number> {
  const due = await q<{ id: string }>(
    `UPDATE business_profiles SET next_run_at = $1::timestamptz + ($2 || ' days')::interval
     WHERE automatic_mode_setting <> 'off' AND (next_run_at IS NULL OR next_run_at <= $1::timestamptz)
     RETURNING id`,
    [now, String(config.cadenceDays)],
  );
  for (const b of due) {
    try {
      await startRun(b.id, now);
    } catch (e) {
      await audit("scheduler", "run.error", "business", b.id, { error: String(e) });
    }
  }
  return due.length;
}

/** FR-31.20: Review-first videos not acted on expire after 7 days and are not posted. */
export async function expireAwaiting(now = new Date()): Promise<number> {
  const rows = await q<{ id: string; project_id: string }>(
    "UPDATE final_videos SET publish_state = 'expired' WHERE publish_state = 'awaiting_approval' AND expires_at IS NOT NULL AND expires_at <= $1 RETURNING id, project_id",
    [now],
  );
  for (const r of rows) {
    await q("UPDATE automation_runs SET outcome = 'expired', status = 'done', finished_at = now() WHERE project_id = $1", [r.project_id]);
    await q("UPDATE publish_jobs SET status = 'failed', error = 'expired' WHERE final_video_id = $1 AND status = 'held'", [r.id]);
  }
  return rows.length;
}

// ---------------------------------------------------------------- owner settings

/**
 * FR-31.1 to FR-31.5. Changing the setting needs the consent screen for that
 * setting. Auto-post is available right away (no earning period). Changes apply to the
 * next run and invalidate policy approvals for runs not yet started.
 */
export async function updateAutomationSettings(businessId: string, actor: string, input: { setting: "off" | "review_first" | "auto_post"; weeklyCap: number; consentConfirmed: boolean }): Promise<void> {
  const b = await getBusiness(businessId);
  if (!["off", "review_first", "auto_post"].includes(input.setting)) throw new UserError("Unknown setting.");
  if (!(Number.isInteger(input.weeklyCap) && input.weeklyCap >= 1 && input.weeklyCap <= 3)) throw new UserError("Choose 1 to 3 videos per week.");
  if (input.setting === "auto_post") {
    const meta = await registryMeta();
    if (b.autopost_revoked || !meta.autopost_global_enabled) throw new UserError("Auto-post is currently switched off by Rample for this account.");
  }
  if (input.setting !== "off" && config.preProduction) {
    // Pre-production: no Instagram linking or consent screen needed to test.
    await ensureTestConnection(businessId);
    input = { ...input, consentConfirmed: true };
  } else if (input.setting !== "off") {
    const conn = await liveConnection(businessId);
    if (!conn || conn.status !== "connected") throw new UserError("Connect Instagram first.");
    if (!input.consentConfirmed && !consentCovers(b.auto_consent_setting, input.setting)) throw new UserError("Please confirm the consent screen.");
  }
  const changed = input.setting !== b.automatic_mode_setting || input.weeklyCap !== b.weekly_video_cap;
  await q(
    `UPDATE business_profiles SET automatic_mode_setting = $2, weekly_video_cap = $3,
       auto_consent_setting = CASE WHEN $4 THEN $2 ELSE auto_consent_setting END,
       auto_consent_at = CASE WHEN $4 THEN now() ELSE auto_consent_at END,
       settings_version = settings_version + CASE WHEN $5 THEN 1 ELSE 0 END,
       next_run_at = CASE WHEN $2 = 'off' THEN NULL WHEN automatic_mode_setting = 'off' THEN now() ELSE next_run_at END,
       updated_at = now()
     WHERE id = $1`,
    [businessId, input.setting, input.weeklyCap, input.setting !== "off" && input.consentConfirmed, changed],
  );
  if (changed) await invalidatePendingPolicies(businessId);
  await audit(actor, "automation.settings_changed", "business", businessId, input);
}

async function invalidatePendingPolicies(businessId: string) {
  await q(
    `UPDATE policy_approvals pa SET invalidated_at = now() FROM automation_runs r
     WHERE pa.run_id = r.id AND pa.business_id = $1 AND r.status = 'pending' AND pa.invalidated_at IS NULL`,
    [businessId],
  );
}

export async function setPaused(businessId: string, actor: string, paused: boolean): Promise<void> {
  await q("UPDATE business_profiles SET paused = $2, settings_version = settings_version + 1, updated_at = now() WHERE id = $1", [businessId, paused]);
  await invalidatePendingPolicies(businessId);
  if (!paused) await requeueHeld(businessId);
  else await q(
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
  const run = await startRun(businessId);
  if (!run) throw new UserError("Automatic Mode is off.");
  return run;
}

// ---------------------------------------------------------------- ops

export async function setAutopostRevoked(businessId: string, actor: string, revoked: boolean): Promise<void> {
  await q(
    `UPDATE business_profiles SET autopost_revoked = $2,
       automatic_mode_setting = CASE WHEN $2 AND automatic_mode_setting = 'auto_post' THEN 'review_first' ELSE automatic_mode_setting END,
       settings_version = settings_version + 1 WHERE id = $1`,
    [businessId, revoked],
  );
  await audit(actor, revoked ? "ops.autopost_revoked" : "ops.autopost_restored", "business", businessId);
}

export async function setAutopostGlobal(actor: string, enabled: boolean): Promise<void> {
  await q("UPDATE registry_meta SET autopost_global_enabled = $1 WHERE id = 1", [enabled]);
  // While off, every run is treated as Review first (see startRun); owner settings are kept.
  await audit(actor, enabled ? "ops.autopost_global_on" : "ops.autopost_global_off", "registry_meta", "1");
}
