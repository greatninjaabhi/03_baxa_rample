// Review tab (PRD Sections 3.5, 7.4, 7.6; FR-27, FR-28, FR-31.39 to FR-31.41, FR-32, FR-37).
import { canSendBack } from "../../core/pipeline-rules";
import { validatePick } from "../../core/router-rules";
import { audit, notify } from "../audit";
import { maybe, newId, one, q, UserError } from "../db";
import { getRegistry } from "../repo";
import { deliver, type FinalVideo } from "./assemble";
import { approveForPosting } from "./publish";
import { enqueueJob } from "./render";
import { type Project, type SceneRow, type Version } from "./storyboard";

async function ctxForVideo(fvId: string) {
  const fv = await maybe<FinalVideo>("SELECT * FROM final_videos WHERE id = $1", [fvId]);
  if (!fv) throw new UserError("Video not found.");
  const p = await one<Project>("SELECT * FROM projects WHERE id = $1", [fv.project_id]);
  const v = await one<Version>("SELECT * FROM storyboard_versions WHERE id = $1", [fv.storyboard_version_id]);
  return { fv, p, v };
}

/** Auto-post: reviewer approval, then the final checks; posts only if all pass. */
export async function reviewerApprove(fvId: string, reviewer: string, notes = ""): Promise<{ queued: boolean; reason?: string }> {
  const { fv, p, v } = await ctxForVideo(fvId);
  if (fv.review_status !== "pending") throw new UserError("This video is not waiting for a reviewer.");
  await q("INSERT INTO human_reviews (id, final_video_id, reviewer, decision, notes) VALUES ($1,$2,$3,'approved',$4)", [newId("hr_"), fvId, reviewer, notes]);
  await q("UPDATE final_videos SET review_status = 'approved' WHERE id = $1", [fvId]);
  await q("UPDATE storyboard_versions SET state = 'complete' WHERE id = $1", [v.id]);
  await q("UPDATE projects SET status = 'complete', updated_at = now() WHERE id = $1", [p.id]);
  await audit(reviewer, "review.approved", "final_video", fvId);
  const r = await approveForPosting(fvId, "auto_post", { passed: true, detail: `approved by reviewer ${reviewer}`, by: reviewer });
  return { queued: r.queued, reason: r.queued ? undefined : r.checks.filter((c) => !c.passed).map((c) => c.detail).join("; ") };
}

export async function reviewerReject(fvId: string, reviewer: string, notes: string): Promise<void> {
  const { fv, p, v } = await ctxForVideo(fvId);
  if (!["pending", "none"].includes(fv.review_status) && fv.technical_check_status !== "failed") throw new UserError("This video cannot be rejected now.");
  await q("INSERT INTO human_reviews (id, final_video_id, reviewer, decision, notes) VALUES ($1,$2,$3,'rejected',$4)", [newId("hr_"), fvId, reviewer, notes]);
  await q("UPDATE final_videos SET review_status = 'rejected', publish_state = 'rejected' WHERE id = $1", [fvId]);
  await q("UPDATE storyboard_versions SET state = 'failed', failure_reason = $2 WHERE id = $1", [v.id, `Rejected by reviewer: ${notes}`.slice(0, 500)]);
  await q("UPDATE projects SET status = 'failed', failure_reason = $2, updated_at = now() WHERE id = $1", [p.id, "Rejected in review"]);
  if (p.run_id) await q("UPDATE automation_runs SET outcome = 'rejected', status = 'done', finished_at = now() WHERE id = $1", [p.run_id]);
  await notify(p.business_id, "rejected", "A Rample reviewer rejected a scheduled video, so nothing was posted.", `/projects/${p.id}`);
  await audit(reviewer, "review.rejected", "final_video", fvId, { notes });
}

/**
 * Send a scene back for re-render on a different model (within the 3-attempt cap).
 */
export async function sendSceneBack(sceneId: string, modelId: string, reviewer: string, notes = "", fvId: string | null = null): Promise<void> {
  const scene = await maybe<SceneRow>("SELECT * FROM scenes WHERE id = $1", [sceneId]);
  if (!scene) throw new UserError("Scene not found.");
  const v = await one<Version>("SELECT * FROM storyboard_versions WHERE id = $1", [scene.storyboard_version_id]);
  const p = await one<Project>("SELECT * FROM projects WHERE id = $1", [v.project_id]);
  if (!["in_review", "complete"].includes(v.state)) throw new UserError("This version is not in review.");
  const attempts = await one<{ n: number }>("SELECT COUNT(*)::int AS n FROM render_jobs WHERE scene_id = $1 AND status IN ('succeeded','failed')", [sceneId]);
  const ok = canSendBack(Number(attempts.n), modelId, scene.model_id);
  if (!ok.ok) throw new UserError(ok.reason!);
  const registry = await getRegistry();
  const pick = validatePick(modelId, scene, registry);
  if (!pick.ok) throw new UserError(`Invalid model: ${pick.error}`);
  const model = registry.find((m) => m.model_id === modelId)!;
  if (fvId) {
    await q("INSERT INTO human_reviews (id, final_video_id, reviewer, decision, notes, scene_id, model_sent_back_to) VALUES ($1,$2,$3,'sent_back',$4,$5,$6)", [newId("hr_"), fvId, reviewer, notes, sceneId, modelId]);
    await q("UPDATE final_videos SET review_status = 'sent_back' WHERE id = $1", [fvId]);
  }
  await q("UPDATE storyboard_versions SET state = 'rendering' WHERE id = $1", [v.id]);
  await q("UPDATE projects SET status = 'rendering', updated_at = now() WHERE id = $1", [p.id]);
  const nextAttempt = (await one<{ n: number }>("SELECT COALESCE(MAX(attempt_number),0)::int AS n FROM render_jobs WHERE scene_id = $1", [sceneId])).n + 1;
  await q("UPDATE scenes SET model_id = $2, render_status = 'queued', model_prompt = COALESCE(model_prompt, motion_prompt) WHERE id = $1", [sceneId, modelId]);
  await enqueueJob({ ...scene, model_id: modelId }, v, modelId, nextAttempt, `reviewer:${reviewer}`);
  await audit(reviewer, "review.sent_back", "scene", sceneId, { modelId, notes });
}

/** FR-32: after one reassembly a person approves or rejects a video that fails its technical check. */
export async function technicalDecision(fvId: string, reviewer: string, approve: boolean, notes = ""): Promise<void> {
  const { fv } = await ctxForVideo(fvId);
  if (fv.technical_check_status !== "failed" || !fv.file_path) throw new UserError("This video is not waiting for a technical decision.");
  await q("INSERT INTO human_reviews (id, final_video_id, reviewer, decision, notes) VALUES ($1,$2,$3,$4,$5)", [newId("hr_"), fvId, reviewer, approve ? "approved" : "rejected", `technical check: ${notes}`]);
  if (approve) {
    await q("UPDATE final_videos SET technical_check_status = 'person_approved' WHERE id = $1", [fvId]);
    await deliver(fvId);
  } else {
    await q("UPDATE final_videos SET technical_check_status = 'person_rejected' WHERE id = $1", [fvId]);
    await reviewerReject(fvId, reviewer, notes || "Failed technical check");
  }
}

export async function rejectStuckProject(projectId: string, reviewer: string, notes: string): Promise<void> {
  const p = await one<Project>("SELECT * FROM projects WHERE id = $1", [projectId]);
  await q("UPDATE storyboard_versions SET state = 'failed', failure_reason = $2 WHERE project_id = $1 AND state = 'in_review'", [projectId, notes]);
  await q("UPDATE projects SET status = 'failed', failure_reason = $2, updated_at = now() WHERE id = $1", [projectId, notes || "Rejected in review"]);
  if (p.run_id) await q("UPDATE automation_runs SET outcome = 'rejected', status = 'done', finished_at = now() WHERE id = $1", [p.run_id]);
  await notify(p.business_id, "rejected", "A video could not be completed and was stopped by the Rample team.", `/projects/${projectId}`);
  await audit(reviewer, "review.project_rejected", "project", projectId, { notes });
}

/** Videos with a major problem waiting in the Review tab (failed renders, failed technical checks). */
export async function reviewIssueCount(): Promise<number> {
  const r = await one<{ n: number }>("SELECT COUNT(*)::int AS n FROM projects WHERE status = 'needs_review' AND deleted_at IS NULL");
  return r.n;
}

/** FR-37: staff grade live router picks. */
export async function gradeDecision(decisionId: string, grade: "agree" | "disagree", reviewer: string): Promise<void> {
  await q("UPDATE router_decisions SET grade = $2, graded_by = $3 WHERE id = $1", [decisionId, grade, reviewer]);
  await audit(reviewer, "router.graded", "router_decision", decisionId, { grade });
}

export async function routerAccuracy(): Promise<{ graded: number; agree: number; rate: number | null }> {
  const r = await one<{ graded: number; agree: number }>("SELECT COUNT(grade)::int AS graded, COUNT(*) FILTER (WHERE grade = 'agree')::int AS agree FROM router_decisions");
  return { graded: r.graded, agree: r.agree, rate: r.graded ? Math.round((r.agree / r.graded) * 1000) / 10 : null };
}
