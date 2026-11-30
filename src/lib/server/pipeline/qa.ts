// Automated visual quality gate (PRD v4 AM4-8). Runs once every scene of a
// version has a rendered clip and before assembly, as its own job step (Q4).
// It checks the raw AI clips, not the assembled video: burned-in text and logos
// would confuse the check, and a bad scene can be re-rendered before assembly.
import fs from "node:fs";
import path from "node:path";
import { QA_FRAME_POINTS, sceneVerdict, videoVerdict } from "../../core/visual-qa";
import { getAi, type QaSceneInput } from "../ai";
import { audit, logCheck } from "../audit";
import { json, maybe, newId, one, q } from "../db";
import { ffmpeg, tmpDir } from "../media/ffmpeg";
import { localPath } from "../storage";
import { inProjectScope } from "../usage";
import { rerenderForQa } from "./render";
import { getScenes, type Project, type Version } from "./storyboard";

/** Extracts one JPEG frame at `t` seconds (works with the bundled FFmpeg). */
export async function extractFrame(clip: string, t: number, out: string, width = 512): Promise<void> {
  await ffmpeg(["-ss", String(Math.max(0, t)), "-i", clip, "-frames:v", "1", "-vf", `scale=${width}:-2`, "-q:v", "4", out]);
}

/** The three frames (15%, 50%, 85% of the scene) and the source photo, base64 JPEG. */
export async function qaInputs(clip: string, photo: string, durationS: number, dir: string, order: number) {
  const frames: string[] = [];
  for (const [i, pt] of QA_FRAME_POINTS.entries()) {
    const f = path.join(dir, `s${order}-f${i}.jpg`);
    await extractFrame(clip, durationS * pt, f);
    frames.push(fs.readFileSync(f).toString("base64"));
  }
  const src = path.join(dir, `s${order}-src.jpg`);
  await ffmpeg(["-i", photo, "-frames:v", "1", "-vf", "scale=512:-2", "-q:v", "4", src]);
  return { frames, source: fs.readFileSync(src).toString("base64") };
}

async function setVersionQa(versionId: string, verdict: string, detail: string) {
  await q("UPDATE storyboard_versions SET qa_verdict = $2, qa_detail = $3 WHERE id = $1", [versionId, verdict, detail.slice(0, 1000)]);
}

/** Runs the check for one project in status 'qa'. */
export async function checkProject(projectId: string): Promise<string> {
  const p = await one<Project>("SELECT * FROM projects WHERE id = $1", [projectId]);
  const v = await maybe<Version>("SELECT * FROM storyboard_versions WHERE project_id = $1 AND state = 'rendering' ORDER BY version DESC LIMIT 1", [projectId]);
  if (!v) {
    await q("UPDATE projects SET status = 'rendering' WHERE id = $1 AND status = 'qa'", [projectId]);
    return "none";
  }
  const scenes = await getScenes(v.id);
  const dir = tmpDir("rample-qa-");
  let verdict: "pass" | "borderline" | "fail" | "error";
  let detail: string;
  try {
    const inputs: QaSceneInput[] = [];
    for (const s of scenes) {
      const asset = await one<{ crop_path: string; subject: string }>("SELECT crop_path, subject FROM assets WHERE id = $1", [s.background_asset_id]);
      const x = await qaInputs(await localPath(s.clip_path!), await localPath(asset.crop_path), Number(s.duration_s), dir, s.scene_order);
      inputs.push({ scene_order: s.scene_order, subject: asset.subject, sourceJpegBase64: x.source, framesJpegBase64: x.frames });
    }
    // One Claude vision call per video, recorded in api_usage with purpose visual_qa.
    const out = await inProjectScope(projectId, () => getAi().visualQa({ scenes: inputs }));
    const scores = scenes.map((s) => {
      const r = out.scenes.find((x) => x.scene_order === s.scene_order);
      return { scene: s, fidelity: Math.min(5, Math.max(1, Math.round(r?.fidelity ?? 1))), issues: r?.issues ?? ["off_topic"], notes: r?.notes ?? "no score returned for this scene" };
    });
    for (const sc of scores) {
      const job = await maybe<{ id: string }>("SELECT id FROM render_jobs WHERE scene_id = $1 AND status = 'succeeded' ORDER BY attempt_number DESC LIMIT 1", [sc.scene.id]);
      await q(
        "INSERT INTO visual_checks (id, project_id, storyboard_version_id, scene_id, render_job_id, model_id, shot_type, fidelity, issues, verdict, notes) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)",
        [newId("vc_"), projectId, v.id, sc.scene.id, job?.id ?? null, sc.scene.model_id, sc.scene.shot_type, sc.fidelity, json(sc.issues), sceneVerdict(sc), sc.notes.slice(0, 500)],
      );
    }
    const vv = videoVerdict(scores.map((x) => ({ scene_order: x.scene.scene_order, fidelity: x.fidelity, issues: x.issues })));
    verdict = vv.verdict;
    detail = vv.reason;
    if (vv.verdict === "fail" && p.origin === "auto") {
      // Re-render the failed scenes on the next untried model within the 3-attempt limit; assembly waits.
      let toReview = 0;
      for (const order of vv.failedScenes) {
        const s = scenes.find((x) => x.scene_order === order)!;
        const why = scores.find((x) => x.scene.id === s.id)!;
        if ((await rerenderForQa(s.id, `fidelity ${why.fidelity}, ${why.issues.join(", ") || "low fidelity"}`)) === "review") toReview++;
      }
      await logCheck({ runId: p.run_id }, "visual_qa", false, `${vv.reason}; ${toReview ? `${toReview} scene(s) out of attempts went to the Review tab` : "re-rendering on another model"}`);
      await audit("visual-qa", "qa.failed", "project", projectId, { scenes: vv.failedScenes, toReview });
      await q("UPDATE projects SET status = 'rendering', updated_at = now() WHERE id = $1", [projectId]);
      return "fail";
    }
  } catch (e) {
    // A QA outage or error fails safe: the video goes to Review first, never straight to posting.
    verdict = "error";
    detail = `the visual check could not run: ${String(e).slice(0, 200)}`;
    await audit("visual-qa", "qa.error", "project", projectId, { error: String(e).slice(0, 500) });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  // Manual Mode (Q9): the result is a warning on the project page; it never blocks or re-renders.
  await setVersionQa(v.id, verdict, detail);
  await logCheck({ runId: p.run_id }, "visual_qa", verdict === "pass", detail);
  await q("UPDATE projects SET status = 'rendering', updated_at = now() WHERE id = $1", [projectId]);
  return verdict;
}

export async function runVisualQaStep(): Promise<number> {
  const rows = await q<{ id: string }>("UPDATE projects SET lock_until = now() + interval '10 minutes' WHERE id IN (SELECT id FROM projects WHERE status = 'qa' AND deleted_at IS NULL AND (lock_until IS NULL OR lock_until < now()) ORDER BY updated_at LIMIT 3) RETURNING id");
  for (const r of rows) {
    try {
      await checkProject(r.id);
    } finally {
      await q("UPDATE projects SET lock_until = NULL WHERE id = $1", [r.id]);
    }
  }
  return rows.length;
}

/** Aggregates by model and shot type for the Models page, next to owner feedback. */
export async function qaStats() {
  return q<{ model_id: string; shot_type: string; checks: number; avg_fidelity: number; fails: number; borderline: number }>(
    `SELECT model_id, shot_type, COUNT(*)::int AS checks, ROUND(AVG(fidelity)::numeric, 2) AS avg_fidelity,
       COUNT(*) FILTER (WHERE verdict = 'fail')::int AS fails, COUNT(*) FILTER (WHERE verdict = 'borderline')::int AS borderline
     FROM visual_checks WHERE model_id IS NOT NULL GROUP BY model_id, shot_type ORDER BY model_id, shot_type`,
  );
}
