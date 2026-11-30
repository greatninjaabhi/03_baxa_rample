// Owner feedback (PRD Section 3.4; FR-31.19, FR-31.36 to FR-31.39).
import { describeUnsupported, validateFacts } from "../../core/facts";
import { audit } from "../audit";
import { json, maybe, newId, one, q, UserError } from "../db";
import { factSourcesFor } from "../repo";
import type { FinalVideo } from "./assemble";
import { approveForPosting } from "./publish";
import type { Project } from "./storyboard";

export async function videoForOwner(fvId: string, businessId: string): Promise<{ fv: FinalVideo; p: Project }> {
  const fv = await maybe<FinalVideo>("SELECT * FROM final_videos WHERE id = $1", [fvId]);
  if (!fv) throw new UserError("Video not found.");
  const p = await one<Project>("SELECT * FROM projects WHERE id = $1", [fv.project_id]);
  if (p.business_id !== businessId || p.deleted_at) throw new UserError("Video not found.");
  return { fv, p };
}

export async function submitFeedback(input: {
  fvId: string;
  businessId: string;
  userId: string;
  thumb: "up" | "down";
  reason?: string | null;
  stars?: number | null;
  redo?: boolean;
}): Promise<{ posted?: boolean; held?: string }> {
  const { fv, p } = await videoForOwner(input.fvId, input.businessId);
  if (!fv.file_path || !["passed", "person_approved"].includes(fv.technical_check_status)) throw new UserError("This video is not ready for feedback yet.");
  const reason = input.reason?.trim() || null;
  if (input.thumb === "down" && !reason) throw new UserError("Tell us why you did not approve this video.");
  if (input.stars != null && !(Number.isInteger(input.stars) && input.stars >= 1 && input.stars <= 5)) throw new UserError("Rate from 1 to 5 stars.");
  if (await maybe("SELECT 1 FROM video_feedback WHERE final_video_id = $1", [fv.id])) throw new UserError("You already rated this video.");
  await q("INSERT INTO video_feedback (id, final_video_id, thumb, reason, stars, redo_requested, rated_by) VALUES ($1,$2,$3,$4,$5,$6,$7)", [
    newId("fb_"),
    fv.id,
    input.thumb,
    reason,
    input.stars ?? null,
    Boolean(input.redo),
    input.userId,
  ]);
  await audit(input.userId, "feedback.submitted", "final_video", fv.id, { thumb: input.thumb, stars: input.stars, redo: input.redo });
  let result: { posted?: boolean; held?: string } = {};
  if (fv.publish_state === "awaiting_approval") {
    // Review first: the thumb is the approval decision (Section 3.4).
    if (input.thumb === "up") {
      const r = await approveForPosting(fv.id, p.origin === "auto" ? "review_first" : "manual", { passed: true, detail: "owner gave a thumbs up", by: input.userId });
      result = r.queued ? { posted: true } : { held: r.checks.filter((c) => !c.passed).map((c) => c.detail).join("; ") };
    } else {
      await q("UPDATE final_videos SET publish_state = 'rejected' WHERE id = $1", [fv.id]);
      if (p.run_id) await q("UPDATE automation_runs SET outcome = 'rejected', status = 'done', finished_at = now() WHERE id = $1", [p.run_id]);
    }
  }
  if (input.redo && p.origin === "auto") {
    const { startRun } = await import("./automation");
    await startRun(p.business_id, new Date(), { isRedo: true });
  }
  return result;
}

/** Owner edits the caption (Review first and Manual Mode); the same fact validator applies. */
export async function editCaption(fvId: string, businessId: string, userId: string, caption: string, hashtagsRaw: string): Promise<void> {
  const { fv, p } = await videoForOwner(fvId, businessId);
  if (fv.publish_state === "posted") throw new UserError("This video is already posted.");
  const hashtags = hashtagsRaw.split(/[\s,]+/).map((h) => h.trim().replace(/^#*/, "#")).filter((h) => h.length > 1).slice(0, 10);
  const sources = await factSourcesFor(p.business_id, p.origin === "auto" ? {} : { ownerPrompt: p.original_prompt, clarifyingAnswer: p.clarifying_answer });
  const r = validateFacts([{ field: "caption", text: caption }, { field: "hashtags", text: hashtags.join(" ") }], sources);
  if (!r.ok) throw new UserError(`${describeUnsupported(r.unsupported)}. Add it as an active promotion or to your profile first.`);
  await q("UPDATE final_videos SET caption = $2, hashtags = $3 WHERE id = $1", [fvId, caption.slice(0, 2200), json(hashtags)]);
  await audit(userId, "caption.edited", "final_video", fvId);
}
