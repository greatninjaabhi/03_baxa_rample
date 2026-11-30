// State machine and gating rules (PRD FR-18, FR-19, FR-21, FR-27, FR-28,
// FR-31.14, FR-31.15, FR-31.17, FR-35, NFR cost management).
import { LIMITS } from "./vocab";

export type VersionState = "draft" | "revised" | "approved" | "rendering" | "in_review" | "complete" | "failed";

const TRANSITIONS: Record<VersionState, VersionState[]> = {
  draft: ["approved"],
  revised: ["approved"],
  approved: ["rendering", "failed"],
  rendering: ["in_review", "complete", "failed"],
  in_review: ["rendering", "complete", "failed"],
  complete: ["rendering"], // a reviewer send-back re-renders one scene
  failed: [],
};

export function canTransition(from: VersionState, to: VersionState): boolean {
  return TRANSITIONS[from].includes(to);
}

export function assertTransition(from: VersionState, to: VersionState): void {
  if (!canTransition(from, to)) throw new Error(`Invalid storyboard version transition ${from} -> ${to}`);
}

const LOCKED: VersionState[] = ["approved", "rendering", "in_review"];

/** FR-35: no edits while a version is rendering or in review. */
export function canEdit(latest: { state: VersionState } | null): { ok: boolean; reason?: string } {
  if (!latest) return { ok: false, reason: "There is no storyboard yet." };
  if (LOCKED.includes(latest.state)) return { ok: false, reason: "Editing is locked while this version is rendering or in review." };
  if (latest.state === "complete") return { ok: true };
  return { ok: true };
}

/** FR-35: only the latest version can be approved, and only from draft or revised. */
export function canApprove(version: { version: number; state: VersionState }, latestVersion: number): { ok: boolean; reason?: string } {
  if (version.version !== latestVersion) return { ok: false, reason: "Only the latest version can be approved." };
  if (version.state !== "draft" && version.state !== "revised") return { ok: false, reason: `Version is ${version.state} and cannot be approved.` };
  return { ok: true };
}

export interface AttemptRecord {
  attempt_number: number;
  model_id: string;
  status: string;
  failure_kind: string | null;
}

/**
 * Provider-failure retries only (no visual QA). Attempt 1 uses the router's
 * pick; a provider failure moves straight to the first fallback. A failure on
 * the fallback goes to a person. At most 3 attempts per scene, the third being
 * a reviewer's send-back to a different model.
 */
export function nextAutomaticAttempt(
  scene: { model_id: string | null; fallback_model_ids: string[] },
  attempts: AttemptRecord[],
): { model_id: string; attempt_number: number } | { needsReview: true; reason: string } | null {
  if (!scene.model_id) return { needsReview: true, reason: "scene has no routed model" };
  const done = [...attempts].sort((a, b) => a.attempt_number - b.attempt_number);
  if (done.length === 0) return { model_id: scene.model_id, attempt_number: 1 };
  const last = done[done.length - 1];
  if (last.status !== "failed") return null;
  if (done.length >= LIMITS.maxRenderAttemptsPerScene) return { needsReview: true, reason: "render attempts exhausted" };
  const tried = new Set(done.map((a) => a.model_id));
  const fallback = scene.fallback_model_ids.find((m) => !tried.has(m));
  if (done.length === 1 && fallback) return { model_id: fallback, attempt_number: 2 };
  return { needsReview: true, reason: done.length === 1 ? "no fallback model available" : "failed on the fallback model" };
}

/** A reviewer send-back gets one more attempt on a different model, within the 3-attempt cap. */
export function canSendBack(attemptCount: number, targetModel: string, currentModel: string | null): { ok: boolean; reason?: string } {
  if (attemptCount >= LIMITS.maxRenderAttemptsPerScene) return { ok: false, reason: "this scene already used its 3 render attempts" };
  if (targetModel === currentModel) return { ok: false, reason: "send-back must use a different model" };
  return { ok: true };
}
