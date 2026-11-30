// Automated visual quality gate decision rules (PRD v4 AM4-8). Claude vision
// scores the raw AI clips before assembly; these rules turn the scores into
// pass, borderline or fail. Thresholds are proposals to confirm with calibration.

export const QA_ISSUES = ["face_distortion", "hand_artifacts", "text_garble", "logo_changed", "background_changed", "watermark", "flicker_or_morph", "off_topic"] as const;
export type QaIssue = (typeof QA_ISSUES)[number];

/** Any of these fails a scene outright. */
export const HARD_FAIL_ISSUES: QaIssue[] = ["face_distortion", "text_garble", "logo_changed", "watermark"];

/** Frames are taken at these points of each scene. */
export const QA_FRAME_POINTS = [0.15, 0.5, 0.85] as const;

export type Verdict = "pass" | "borderline" | "fail";

export interface SceneScore {
  scene_order: number;
  fidelity: number;
  issues: string[];
  notes: string;
}

export function sceneVerdict(s: Pick<SceneScore, "fidelity" | "issues">): Verdict {
  if (s.fidelity <= 2 || s.issues.some((i) => HARD_FAIL_ISSUES.includes(i as QaIssue))) return "fail";
  if (s.fidelity === 3) return "borderline";
  return "pass";
}

/**
 * fail: any scene with fidelity <= 2 or a hard issue (re-render that scene).
 * borderline: lowest fidelity 3, or average below 4 (forced to Review first).
 * pass: continue to assembly.
 */
export function videoVerdict(scores: Pick<SceneScore, "scene_order" | "fidelity" | "issues">[]): { verdict: Verdict; failedScenes: number[]; reason: string } {
  if (!scores.length) return { verdict: "borderline", failedScenes: [], reason: "no scenes were scored" };
  const failed = scores.filter((s) => sceneVerdict(s) === "fail").map((s) => s.scene_order);
  if (failed.length) return { verdict: "fail", failedScenes: failed, reason: `scene(s) ${failed.join(", ")} show visible damage` };
  const min = Math.min(...scores.map((s) => s.fidelity));
  const avg = scores.reduce((t, s) => t + s.fidelity, 0) / scores.length;
  if (min === 3 || avg < 4) return { verdict: "borderline", failedScenes: [], reason: `the visual check scored the clips as borderline (lowest ${min}, average ${avg.toFixed(1)} of 5)` };
  return { verdict: "pass", failedScenes: [], reason: `every clip looks right (average ${avg.toFixed(1)} of 5)` };
}
