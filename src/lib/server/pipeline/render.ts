// Render service (PRD Section 4; FR-19, FR-21, FR-27, FR-28, FR-31.14 to FR-31.17).
// There is no spend gate or credit cap: every queued scene job is submitted.
// Spend is still recorded in the monthly ledger for reporting.
import { nextAutomaticAttempt } from "../../core/pipeline-rules";
import type { RegistryModel } from "../../core/router-rules";
import { audit } from "../audit";
import { newId, one, q, json } from "../db";
import { getAdapter, isOutOfCredits } from "../providers";
import { addSpend, getRegistry } from "../repo";
import { createPublicLink, putFile, revokePublicLink } from "../storage";
import { getScenes, type Project, type SceneRow, type Version } from "./storyboard";

export interface RenderJob {
  id: string;
  scene_id: string;
  project_id: string;
  storyboard_version_id: string;
  initiated_by: string;
  provider: string;
  provider_request_id: string | null;
  model_id: string;
  input: Record<string, unknown>;
  status: "queued" | "submitted" | "succeeded" | "failed" | "cancelled" | "blocked";
  estimated_credits: number;
  credits_used: number;
  idempotency_key: string;
  attempt_number: number;
  error: string | null;
  failure_kind: string | null;
  submitted_at: Date | null;
  created_at: Date;
}

const STALE_SUBMIT_MS = 10 * 60_000;

/**
 * Captions, subtitles and details are a separate layer drawn over the finished video
 * (assembly.ts), so the animated clip itself must never contain any.
 */
export const NO_TEXT_IN_CLIP = "Do not add any captions, subtitles, titles, words or watermarks; keep any signage already in the photo unchanged.";

/** Called right after a person's or a policy approval. */
export async function startRender(versionId: string, initiatedBy: string, now = new Date()): Promise<void> {
  const v = await one<Version>("SELECT * FROM storyboard_versions WHERE id = $1", [versionId]);
  if (v.state !== "approved") throw new Error(`Version ${versionId} is ${v.state}, not approved`);
  if (v.approval_type === "policy") {
    // AM4-2: a policy approval must still be valid (not invalidated, valid_until ahead) before credits are spent.
    const { policyStatus } = await import("./automation");
    const pol = await policyStatus(v.policy_approval_id, now);
    if (!pol.valid) {
      await q("UPDATE storyboard_versions SET state = 'failed', failure_reason = $2 WHERE id = $1", [versionId, `Not rendered: ${pol.reason}`]);
      await q("UPDATE projects SET status = 'failed', failure_reason = $2 WHERE id = $1", [v.project_id, `Not rendered: ${pol.reason}`]);
      await audit(initiatedBy, "render.blocked_by_policy", "storyboard_version", versionId, { reason: pol.reason });
      return;
    }
  }
  await q("UPDATE storyboard_versions SET state = 'rendering' WHERE id = $1", [versionId]);
  await q("UPDATE projects SET status = 'rendering', updated_at = now() WHERE id = $1", [v.project_id]);
  for (const s of await getScenes(versionId)) {
    if (s.render_status === "done") continue; // every scene is rendered by a video model
    const next = nextAutomaticAttempt(s, []);
    if (next && "model_id" in next) await enqueueJob(s, v, next.model_id, next.attempt_number, initiatedBy);
    else await markSceneForReview(s, v, next && "reason" in next ? next.reason : "no model");
  }
}

export async function enqueueJob(scene: SceneRow, v: Version, modelId: string, attempt: number, initiatedBy: string): Promise<void> {
  const registry = await getRegistry();
  const model = registry.find((m) => m.model_id === modelId);
  if (!model) throw new Error(`Unknown model ${modelId}`);
  const est = getAdapter().cost(model, Number(scene.duration_s));
  await q(
    `INSERT INTO render_jobs (id, scene_id, project_id, storyboard_version_id, initiated_by, provider, model_id, input, estimated_credits, idempotency_key, attempt_number)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (idempotency_key) DO NOTHING`,
    [
      newId("job_"), scene.id, v.project_id, v.id, initiatedBy, model.provider, model.model_id,
      json({ prompt: scene.model_prompt ?? scene.motion_prompt, duration_s: Number(scene.duration_s), aspect_ratio: "9:16", background_asset_id: scene.background_asset_id }),
      est, `${scene.id}:attempt:${attempt}`, attempt,
    ],
  );
  await q("UPDATE scenes SET render_status = 'queued', render_key = $2 WHERE id = $1", [scene.id, `${scene.id}:attempt:${attempt}`]);
}

async function markSceneForReview(scene: SceneRow, v: Version, reason: string) {
  await q("UPDATE scenes SET render_status = 'needs_review', route_flag = COALESCE(route_flag, $2) WHERE id = $1", [scene.id, reason.slice(0, 120)]);
  await audit("render-service", "scene.needs_review", "scene", scene.id, { reason, version: v.id });
}

/** Returns false when another tick already finished this job, so callers do not handle it twice. */
async function failJob(job: RenderJob, kind: "provider" | "timeout", error: string): Promise<boolean> {
  const r = await q("UPDATE render_jobs SET status = 'failed', failure_kind = $2, error = $3, finished_at = now(), credits_used = 0 WHERE id = $1 AND status IN ('queued','submitted') RETURNING id", [
    job.id,
    kind,
    error.slice(0, 1000),
  ]);
  return r.length > 0;
}

/** AM4-8: a scene that failed the visual check is re-rendered on the next untried model, counted as a normal attempt. */
export async function rerenderForQa(sceneId: string, reason: string): Promise<"queued" | "review"> {
  const scene = await one<SceneRow>("SELECT * FROM scenes WHERE id = $1", [sceneId]);
  const v = await one<Version>("SELECT * FROM storyboard_versions WHERE id = $1", [scene.storyboard_version_id]);
  const attempts = await q<RenderJob>("SELECT * FROM render_jobs WHERE scene_id = $1 ORDER BY attempt_number", [sceneId]);
  const last = attempts[attempts.length - 1];
  if (last && last.status === "succeeded") {
    await q("UPDATE render_jobs SET failure_kind = 'qa_failed', error = $2 WHERE id = $1", [last.id, `visual check: ${reason}`.slice(0, 1000)]);
  }
  const { LIMITS } = await import("../../core/vocab");
  const tried = new Set(attempts.map((a) => a.model_id));
  const candidates = [...scene.fallback_model_ids, ...(await getRegistry()).filter((m) => m.enabled && m.status !== "not_usable" && (getAdapter().ready?.(m) ?? true)).map((m) => m.model_id)];
  const nextModel = candidates.find((m) => !tried.has(m));
  if (attempts.length >= LIMITS.maxRenderAttemptsPerScene || !nextModel) {
    await markSceneForReview(scene, v, `failed the visual check and has no attempts left (${reason})`.slice(0, 120));
    return "review";
  }
  await q("UPDATE scenes SET model_id = $2, render_status = 'queued', clip_path = NULL, reused_from_scene_id = NULL WHERE id = $1", [sceneId, nextModel]);
  await enqueueJob({ ...scene, model_id: nextModel }, v, nextModel, attempts.length + 1, "visual-qa");
  await audit("visual-qa", "scene.rerender", "scene", sceneId, { model: nextModel, reason });
  return "queued";
}

/** AM4-1 and Q1: when Automatic Mode is turned off, queued jobs are cancelled; submitted jobs finish and their spend is recorded. */
export async function cancelQueuedJobs(projectId: string): Promise<number> {
  const rows = await q("UPDATE render_jobs SET status = 'cancelled', failure_kind = 'cancelled', error = 'Automatic Mode was turned off', finished_at = now() WHERE project_id = $1 AND status = 'queued' RETURNING id", [projectId]);
  if (rows.length) await q("UPDATE scenes SET render_status = 'failed' WHERE id IN (SELECT scene_id FROM render_jobs WHERE project_id = $1 AND status = 'cancelled') AND render_status = 'queued'", [projectId]);
  return rows.length;
}

async function afterProviderFailure(job: RenderJob) {
  const scene = await one<SceneRow>("SELECT * FROM scenes WHERE id = $1", [job.scene_id]);
  const v = await one<Version>("SELECT * FROM storyboard_versions WHERE id = $1", [job.storyboard_version_id]);
  const attempts = await q<RenderJob>("SELECT * FROM render_jobs WHERE scene_id = $1 ORDER BY attempt_number", [scene.id]);
  const next = nextAutomaticAttempt(scene, attempts);
  if (next && "model_id" in next) {
    // FR-27: a provider failure moves the scene straight to the fallback model.
    await q("UPDATE scenes SET model_id = $2 WHERE id = $1", [scene.id, next.model_id]);
    await enqueueJob({ ...scene, model_id: next.model_id }, v, next.model_id, next.attempt_number, "render-service:fallback");
  } else if (next && "needsReview" in next) {
    // FR-28: still failing after the fallback goes to a person in the review tab.
    await markSceneForReview(scene, v, next.reason);
  }
}

/** Submits queued jobs (no spend gate or budget check). */
export async function processQueuedJobs(now = new Date()): Promise<number> {
  const jobs = await q<RenderJob>(
    "SELECT * FROM render_jobs WHERE status = 'queued' AND (submitted_at IS NULL OR submitted_at < $1) ORDER BY created_at LIMIT 20",
    [new Date(now.getTime() - STALE_SUBMIT_MS)],
  );
  let n = 0;
  const registry = await getRegistry();
  for (const job of jobs) {
    // Claim the job so concurrent ticks never submit it twice.
    const claimed = await q("UPDATE render_jobs SET submitted_at = now() WHERE id = $1 AND status = 'queued' AND (submitted_at IS NULL OR submitted_at < $2) RETURNING id", [
      job.id,
      new Date(now.getTime() - STALE_SUBMIT_MS),
    ]);
    if (!claimed.length) continue;
    const v = await one<Version>("SELECT * FROM storyboard_versions WHERE id = $1", [job.storyboard_version_id]);
    const p = await one<Project>("SELECT * FROM projects WHERE id = $1", [job.project_id]);
    const scene = await one<SceneRow>("SELECT * FROM scenes WHERE id = $1", [job.scene_id]);
    if (p.deleted_at) {
      await q("UPDATE render_jobs SET status = 'cancelled', failure_kind = 'cancelled', error = 'project deleted', finished_at = now(), credits_used = 0 WHERE id = $1", [job.id]);
      continue;
    }
    const model = registry.find((m) => m.model_id === job.model_id);
    if (!model || !model.enabled || model.status === "not_usable") {
      await failJob(job, "provider", `Model ${job.model_id} is no longer usable`);
      await afterProviderFailure(job);
      continue;
    }
    const crop = await one<{ crop_path: string }>("SELECT crop_path FROM assets WHERE id = $1", [scene.background_asset_id]);
    let link: { token: string; url: string } | null = null;
    try {
      link = await createPublicLink(crop.crop_path, 6 * 3600);
      const sent = await getAdapter().submit({
        model,
        prompt: `${String(job.input.prompt ?? scene.motion_prompt).trim()} ${NO_TEXT_IN_CLIP}`,
        startImagePath: crop.crop_path,
        startImageUrl: link.url,
        sceneDurationS: Number(scene.duration_s),
        aspectRatio: "9:16",
        idempotencyKey: job.idempotency_key,
        avoidProviders: await providersOutOfCredits(),
      });
      // The job may have gone to the model's backup provider (Pika when Higgsfield is out of credits).
      const provider = sent.provider ?? job.provider;
      const estimate = provider === job.provider ? Number(job.estimated_credits) : getAdapter().cost(model, Number(scene.duration_s), provider);
      await q("UPDATE render_jobs SET status = 'submitted', provider = $4, estimated_credits = $5, provider_request_id = $2, input = input || $3::jsonb WHERE id = $1", [
        job.id, sent.requestId, json({ start_image_link: link.token, ...(sent.note ? { provider_note: sent.note } : {}) }), provider, estimate,
      ]);
      await q("UPDATE scenes SET render_status = 'rendering' WHERE id = $1", [scene.id]);
      await addSpend(p.business_id, estimate, now);
      if (provider !== job.provider) await audit("render-service", "render.provider_switched", "render_job", job.id, { model: model.model_id, from: job.provider, to: provider, reason: sent.note ?? null });
      await audit(job.initiated_by, "render.submitted", "render_job", job.id, { model: model.model_id, provider, attempt: job.attempt_number, estimated_credits: estimate });
      n++;
    } catch (e) {
      await revokePublicLink(link?.token);
      await failJob(job, "provider", `Submit failed: ${String(e)}`);
      await afterProviderFailure(job);
    }
  }
  return n;
}

async function storeOutput(job: RenderJob, output: { storagePath?: string; url?: string }): Promise<string> {
  if (output.storagePath) return output.storagePath;
  const res = await fetch(output.url!);
  if (!res.ok) throw new Error(`Could not download clip: ${res.status}`);
  const p = await one<{ business_id: string }>("SELECT business_id FROM projects WHERE id = $1", [job.project_id]);
  return putFile(`businesses/${p.business_id}/clips/${job.scene_id}-${job.attempt_number}.mp4`, Buffer.from(await res.arrayBuffer()));
}

/**
 * A job still pending after this long is treated as a provider failure and moved to its fallback model.
 * Kept generous: a job given up on usually still finishes (and is billed) at the provider, so a short
 * timeout pays for the same clip twice.
 */
export function pollTimeoutMs(model: RegistryModel | undefined): number {
  return Math.max(25 * 60_000, (model?.latency_s ?? 180) * 6 * 1000);
}

/** Providers that reported "out of credits" in the last 30 minutes. */
export async function providersOutOfCredits(): Promise<string[]> {
  const rows = await q<{ provider: string; error: string }>(
    "SELECT DISTINCT provider, error FROM render_jobs WHERE status = 'failed' AND finished_at > now() - interval '30 minutes' AND error IS NOT NULL",
  );
  const retried = await q<{ provider: string }>(
    "SELECT DISTINCT detail->>'from' AS provider FROM audit_events WHERE action = 'render.out_of_credits_retry' AND created_at > now() - interval '30 minutes'",
  );
  return [...new Set([...rows.filter((r) => isOutOfCredits(r.error)).map((r) => r.provider), ...retried.map((r) => r.provider)])].filter(Boolean);
}

/**
 * The provider ran out of credits after accepting the job. That says nothing about the clip, so the
 * same job goes back in the queue for the model's backup provider instead of using up a fallback attempt.
 */
async function retryOnBackup(job: RenderJob, model: RegistryModel | undefined, error: string): Promise<boolean> {
  if (!model || !isOutOfCredits(error) || job.provider !== model.provider || !getAdapter().backupProvider?.(model)) return false;
  if ((job.error ?? "").includes("retrying on backup")) return false; // once per job: never a loop
  const back = await q(
    "UPDATE render_jobs SET status = 'queued', submitted_at = NULL, provider_request_id = NULL, error = $2, finished_at = NULL WHERE id = $1 AND status = 'submitted' RETURNING id",
    [job.id, `${job.provider} out of credits; retrying on backup`],
  );
  if (!back.length) return false;
  await revokePublicLink(String(job.input.start_image_link ?? "") || null);
  await q("UPDATE scenes SET render_status = 'queued' WHERE id = $1", [job.scene_id]);
  await audit("render-service", "render.out_of_credits_retry", "render_job", job.id, { model: job.model_id, from: job.provider, error: error.slice(0, 200) });
  return true;
}

export async function pollSubmittedJobs(now = new Date()): Promise<number> {
  const jobs = await q<RenderJob>("SELECT * FROM render_jobs WHERE status = 'submitted' ORDER BY submitted_at LIMIT 50");
  const registry = await getRegistry();
  // Scenes are checked and downloaded in parallel; each job is claimed by a
  // conditional update, so overlapping ticks never finish one job twice.
  const done = await Promise.all(jobs.map((job) => pollOne(job, registry, now).catch((e) => (console.error("[render.poll]", job.id, e), false))));
  return done.filter(Boolean).length;
}

async function pollOne(job: RenderJob, registry: RegistryModel[], now: Date): Promise<boolean> {
  const model = registry.find((m) => m.model_id === job.model_id) as RegistryModel | undefined;
  const p = await one<Project>("SELECT * FROM projects WHERE id = $1", [job.project_id]);
  let result;
  try {
    result = model ? await getAdapter().poll(model, job.provider_request_id!, job.provider) : { status: "failed" as const, error: "model removed" };
  } catch (e) {
    result = { status: "pending" as const, error: String(e) };
  }
  if (result.status === "pending") {
    if (job.submitted_at && now.getTime() - new Date(job.submitted_at).getTime() > pollTimeoutMs(model)) {
      // Stop the provider where it allows it, so the abandoned clip is not billed.
      if (model && job.provider_request_id) await getAdapter().cancel(model, job.provider_request_id, job.status, job.provider).catch(() => false);
      if (!(await failJob(job, "timeout", "Provider did not finish in time"))) return false;
      await addSpend(p.business_id, -Number(job.estimated_credits), now);
      await afterProviderFailure(job);
      return true;
    }
    return false;
  }
  if (result.status === "failed") {
    if (await retryOnBackup(job, model, result.error)) {
      await addSpend(p.business_id, -Number(job.estimated_credits), now);
      return true;
    }
    if (!(await failJob(job, "provider", result.error))) return false;
    await revokePublicLink(String(job.input.start_image_link ?? "") || null);
    await addSpend(p.business_id, -Number(job.estimated_credits), now); // failed provider jobs are not charged
    await afterProviderFailure(job);
    return true;
  }
  let clip: string;
  try {
    clip = await storeOutput(job, result.output);
  } catch (e) {
    if (!(await failJob(job, "provider", String(e)))) return false;
    await addSpend(p.business_id, -Number(job.estimated_credits), now);
    await afterProviderFailure(job);
    return true;
  }
  const used = result.credits ?? Number(job.estimated_credits);
  const claimed = await q("UPDATE render_jobs SET status = 'succeeded', output_url = $2, credits_used = $3, finished_at = now() WHERE id = $1 AND status = 'submitted' RETURNING id", [job.id, clip, used]);
  if (!claimed.length) return false;
  await revokePublicLink(String(job.input.start_image_link ?? "") || null);
  if (used !== Number(job.estimated_credits)) await addSpend(p.business_id, used - Number(job.estimated_credits), now);
  if (p.run_id) await q("UPDATE automation_runs SET credits_spent = credits_spent + $2 WHERE id = $1", [p.run_id, used]);
  await q("UPDATE scenes SET render_status = 'done', clip_path = $2, model_id = $3 WHERE id = $1", [job.scene_id, clip, job.model_id]);
  await audit("render-service", "render.succeeded", "render_job", job.id, { credits_used: used });
  return true;
}

/** Cancels in-flight provider jobs where the provider allows it (FR-36). */
export async function cancelProjectJobs(projectId: string): Promise<{ cancelled: number; notCancellable: number }> {
  const jobs = await q<RenderJob>("SELECT * FROM render_jobs WHERE project_id = $1 AND status IN ('queued','submitted')", [projectId]);
  const registry = await getRegistry();
  let cancelled = 0;
  let notCancellable = 0;
  for (const job of jobs) {
    if (job.status === "queued") {
      await q("UPDATE render_jobs SET status = 'cancelled', failure_kind = 'cancelled', finished_at = now() WHERE id = $1", [job.id]);
      cancelled++;
      continue;
    }
    const model = registry.find((m) => m.model_id === job.model_id);
    const ok = model && job.provider_request_id ? await getAdapter().cancel(model, job.provider_request_id, job.status, job.provider).catch(() => false) : false;
    if (ok) {
      await q("UPDATE render_jobs SET status = 'cancelled', failure_kind = 'cancelled', finished_at = now() WHERE id = $1", [job.id]);
      const p = await one<{ business_id: string }>("SELECT business_id FROM projects WHERE id = $1", [projectId]);
      await addSpend(p.business_id, -Number(job.estimated_credits));
      cancelled++;
    } else notCancellable++;
  }
  return { cancelled, notCancellable };
}
