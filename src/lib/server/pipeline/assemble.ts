// Assembly orchestration and delivery (FR-23, FR-24, FR-29, FR-32, FR-31.18, FR-31.22).
import fs from "node:fs";
import path from "node:path";
import { technicalCheck } from "../../core/automation-rules";
import { LIMITS } from "../../core/vocab";
import { audit, logCheck, notify } from "../audit";
import { json, maybe, newId, one, q } from "../db";
import { assembleWithFfmpeg, assembleWithShotstack, shotstackStatus, synthesizeVoiceover, type AssemblyScene } from "../media/assembly";
import { posterFrame, probe, tmpDir } from "../media/ffmpeg";
import { getBusiness } from "../repo";
import { createPublicLink, localPath, putLocalFile } from "../storage";
import { getScenes, type Project, type SceneRow, type Version } from "./storyboard";

export interface FinalVideo {
  id: string;
  project_id: string;
  storyboard_version_id: string;
  file_path: string | null;
  poster_path: string | null;
  duration_s: number | null;
  planned_duration_s: number;
  assembly_id: string | null;
  assembly_attempt: number;
  assembly_status: string;
  technical_check_status: "pending" | "passed" | "failed" | "person_approved" | "person_rejected";
  technical_check_detail: { failures?: string[] };
  caption: string;
  hashtags: string[];
  export_count: number;
  review_status: "none" | "pending" | "approved" | "sent_back" | "rejected";
  publish_state: "not_posted" | "awaiting_approval" | "approved" | "rejected" | "expired" | "posted";
  held_reason: string | null;
  expires_at: Date | null;
  approved_by: string | null;
  created_at: Date;
}

async function lockProject(projectId: string): Promise<boolean> {
  const r = await q("UPDATE projects SET lock_until = now() + interval '10 minutes' WHERE id = $1 AND (lock_until IS NULL OR lock_until < now()) RETURNING id", [projectId]);
  return r.length > 0;
}

async function unlockProject(projectId: string) {
  await q("UPDATE projects SET lock_until = NULL WHERE id = $1", [projectId]);
}

/** Moves rendering versions forward: to assembly when every scene is ready, to a person when one is stuck. */
export async function advanceVersions(): Promise<number> {
  const versions = await q<Version & { origin: string; business_id: string }>(
    `SELECT v.*, p.origin, p.business_id FROM storyboard_versions v JOIN projects p ON p.id = v.project_id
     WHERE v.state = 'rendering' AND p.deleted_at IS NULL ORDER BY v.created_at LIMIT 20`,
  );
  let n = 0;
  for (const v of versions) {
    const scenes = await getScenes(v.id);
    const animated = scenes; // every scene is an AI clip
    const inFlight = animated.some((s) => s.render_status === "queued" || s.render_status === "rendering" || s.render_status === "pending");
    const stuck = animated.filter((s) => s.render_status === "needs_review" || s.render_status === "failed");
    if (inFlight) continue;
    if (stuck.length) {
      await q("UPDATE storyboard_versions SET state = 'in_review' WHERE id = $1 AND state = 'rendering'", [v.id]);
      await q("UPDATE projects SET status = 'needs_review', updated_at = now() WHERE id = $1", [v.project_id]);
      await notify(v.business_id, "needs_review", "Action needed: a scene could not be rendered on any model. Open the Review tab to re-render it or stop the video.", "/staff/review");
      n++;
      continue;
    }
    if (!(await lockProject(v.project_id))) continue;
    try {
      await assembleVersion(v.id);
      n++;
    } finally {
      await unlockProject(v.project_id);
    }
  }
  // Shotstack renders in flight.
  for (const fv of await q<FinalVideo>("SELECT * FROM final_videos WHERE assembly_status = 'running' AND assembly_id IS NOT NULL")) {
    if (!(await lockProject(fv.project_id))) continue;
    try {
      await pollShotstack(fv);
    } finally {
      await unlockProject(fv.project_id);
    }
  }
  return n;
}

async function ensureVoiceover(scene: SceneRow, businessId: string): Promise<string | null> {
  if (!scene.voiceover.trim()) return null;
  if (scene.voiceover_path) return localPath(scene.voiceover_path).catch(() => null);
  const dir = tmpDir("rample-vo-");
  try {
    const f = path.join(dir, "vo.wav");
    await synthesizeVoiceover(scene.voiceover, f);
    const stored = await putLocalFile(`businesses/${businessId}/voiceover/${scene.id}.wav`, f);
    await q("UPDATE scenes SET voiceover_path = $2 WHERE id = $1", [scene.id, stored]);
    return localPath(stored);
  } catch (e) {
    await audit("assembly", "voiceover.failed", "scene", scene.id, { error: String(e) });
    return null;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Fetches every scene's clip, photo and voiceover at once (network-bound), rather than one scene after another. */
async function assemblyScenes(scenes: SceneRow[], businessId: string): Promise<AssemblyScene[]> {
  return Promise.all(
    scenes.map(async (s) => {
      const asset = await one<{ crop_path: string }>("SELECT crop_path FROM assets WHERE id = $1", [s.background_asset_id]);
      const [clipFile, photoFile, voiceoverFile] = await Promise.all([
        s.clip_path ? localPath(s.clip_path) : Promise.resolve(null),
        localPath(asset.crop_path),
        ensureVoiceover(s, businessId),
      ]);
      return {
        order: s.scene_order,
        durationS: Number(s.duration_s),
        treatment: s.treatment,
        clipFile,
        photoFile,
        onScreenText: s.on_screen_text,
        voiceover: s.voiceover,
        voiceoverFile,
      };
    }),
  );
}

export async function assembleVersion(versionId: string, attempt = 1): Promise<FinalVideo> {
  const v = await one<Version>("SELECT * FROM storyboard_versions WHERE id = $1", [versionId]);
  const p = await one<Project>("SELECT * FROM projects WHERE id = $1", [v.project_id]);
  const b = await getBusiness(p.business_id);
  const scenes = await getScenes(versionId);
  const planned = scenes.reduce((s, x) => s + Number(x.duration_s), 0);
  await q("UPDATE projects SET status = 'assembling', updated_at = now() WHERE id = $1", [p.id]);
  const fvId = newId("fv_");
  await q(
    `INSERT INTO final_videos (id, project_id, storyboard_version_id, planned_duration_s, assembly_attempt, assembly_status, caption, hashtags)
     VALUES ($1,$2,$3,$4,$5,'running',$6,$7)`,
    [fvId, p.id, versionId, planned, attempt, v.caption, json(v.hashtags)],
  );
  const aScenes = await assemblyScenes(scenes, p.business_id);
  const logo = b.logo_path ? await localPath(b.logo_path).catch(() => null) : null;

  if (process.env.SHOTSTACK_API_KEY) {
    try {
      const withUrls = [];
      for (const s of aScenes) {
        const sc = scenes.find((x) => x.scene_order === s.order)!;
        const asset = await one<{ crop_path: string }>("SELECT crop_path FROM assets WHERE id = $1", [sc.background_asset_id]);
        withUrls.push({
          ...s,
          clipUrl: sc.clip_path ? (await createPublicLink(sc.clip_path, 6 * 3600)).url : null,
          photoUrl: (await createPublicLink(asset.crop_path, 6 * 3600)).url,
          voiceoverUrl: sc.voiceover_path ? (await createPublicLink(sc.voiceover_path, 6 * 3600)).url : null,
        });
      }
      const { renderId } = await assembleWithShotstack({
        scenes: withUrls,
        logoUrl: b.logo_path ? (await createPublicLink(b.logo_path, 6 * 3600)).url : null,
        musicUrl: (process.env.MUSIC_URL ?? process.env.MUSIC_TRACKS ?? "").split(",")[0]?.trim() || null,
      });
      await q("UPDATE final_videos SET assembly_id = $2 WHERE id = $1", [fvId, renderId]);
      return one<FinalVideo>("SELECT * FROM final_videos WHERE id = $1", [fvId]);
    } catch (e) {
      await audit("assembly", "shotstack.failed_using_ffmpeg", "final_video", fvId, { error: String(e) });
    }
  }

  const dir = tmpDir("rample-out-");
  let check: { passed: boolean; failures: string[] };
  try {
    const out = path.join(dir, "final.mp4");
    await assembleWithFfmpeg({ scenes: aScenes, logoFile: logo, musicMood: v.music_mood, brandColor: b.brand_colors[0] ?? null, outFile: out });
    check = await storeAndProbe(fvId, out, dir, p, planned);
  } catch (e) {
    const failure = `assembly error: ${String(e).slice(0, 300)}`;
    await q("UPDATE final_videos SET assembly_status = 'failed', technical_check_detail = $2 WHERE id = $1", [fvId, json({ failures: [failure] })]);
    check = { passed: false, failures: [failure] };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  return afterTechnicalCheck(fvId, check, attempt);
}

async function storeAndProbe(fvId: string, file: string, dir: string, p: Project, planned: number): Promise<{ passed: boolean; failures: string[] }> {
  const stored = await putLocalFile(`businesses/${p.business_id}/videos/${fvId}.mp4`, file);
  const poster = path.join(dir, `${fvId}.jpg`);
  await posterFrame(file, poster).catch(() => undefined);
  const posterStored = fs.existsSync(poster) ? await putLocalFile(`businesses/${p.business_id}/videos/${fvId}.jpg`, poster) : null;
  const pr = await probe(file);
  await q("UPDATE final_videos SET file_path = $2, poster_path = $3, duration_s = $4, assembly_status = 'done' WHERE id = $1", [fvId, stored, posterStored, pr.durationS]);
  return technicalCheck(pr, planned);
}

async function pollShotstack(fv: FinalVideo) {
  const st = await shotstackStatus(fv.assembly_id!);
  if (st.status === "pending") return;
  const p = await one<Project>("SELECT * FROM projects WHERE id = $1", [fv.project_id]);
  if (st.status === "failed") {
    await q("UPDATE final_videos SET assembly_status = 'failed' WHERE id = $1", [fv.id]);
    await afterTechnicalCheck(fv.id, { passed: false, failures: [`Shotstack: ${st.error}`] }, fv.assembly_attempt);
    return;
  }
  const dir = tmpDir("rample-ss-");
  let check: { passed: boolean; failures: string[] };
  try {
    const res = await fetch(st.url!);
    if (!res.ok) throw new Error(`download failed: ${res.status}`);
    const f = path.join(dir, "final.mp4");
    fs.writeFileSync(f, Buffer.from(await res.arrayBuffer()));
    check = await storeAndProbe(fv.id, f, dir, p, Number(fv.planned_duration_s));
  } catch (e) {
    await q("UPDATE final_videos SET assembly_status = 'failed' WHERE id = $1", [fv.id]);
    check = { passed: false, failures: [`Shotstack output: ${String(e).slice(0, 200)}`] };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  await afterTechnicalCheck(fv.id, check, fv.assembly_attempt);
}

/** FR-32: a failed technical check reassembles once, then a person decides. */
async function afterTechnicalCheck(fvId: string, check: { passed: boolean; failures: string[] }, attempt: number): Promise<FinalVideo> {
  const fv = await one<FinalVideo>("SELECT * FROM final_videos WHERE id = $1", [fvId]);
  await logCheck({ finalVideoId: fvId }, "technical", check.passed, check.passed ? `duration, 1080x1920, audio OK (attempt ${attempt})` : check.failures.join("; "));
  if (check.passed) {
    await q("UPDATE final_videos SET technical_check_status = 'passed', technical_check_detail = $2 WHERE id = $1", [fvId, json({ failures: [] })]);
    return deliver(fvId);
  }
  await q("UPDATE final_videos SET technical_check_status = 'failed', technical_check_detail = $2 WHERE id = $1", [fvId, json({ failures: check.failures })]);
  if (attempt < 2) {
    await audit("assembly", "technical_check.reassemble", "final_video", fvId, { failures: check.failures });
    return assembleVersion(fv.storyboard_version_id, attempt + 1);
  }
  const p = await one<Project>("SELECT * FROM projects WHERE id = $1", [fv.project_id]);
  await q("UPDATE storyboard_versions SET state = 'in_review' WHERE id = $1", [fv.storyboard_version_id]);
  await q("UPDATE projects SET status = 'needs_review', updated_at = now() WHERE id = $1", [p.id]);
  await notify(p.business_id, "needs_review", "Action needed: a video failed its technical check twice. Open the Review tab to approve or reject it.", "/staff/review");
  return one<FinalVideo>("SELECT * FROM final_videos WHERE id = $1", [fvId]);
}

/** Delivery by mode once a video passes its technical check (or a person approves it). */
export async function deliver(fvId: string): Promise<FinalVideo> {
  const fv = await one<FinalVideo>("SELECT * FROM final_videos WHERE id = $1", [fvId]);
  const p = await one<Project>("SELECT * FROM projects WHERE id = $1", [fv.project_id]);
  const run = p.run_id ? await maybe<{ id: string; setting: string }>("SELECT id, setting FROM automation_runs WHERE id = $1", [p.run_id]) : null;
  if (p.origin !== "auto" || !run) {
    await q("UPDATE storyboard_versions SET state = 'complete' WHERE id = $1", [fv.storyboard_version_id]);
    await q("UPDATE projects SET status = 'complete', updated_at = now() WHERE id = $1", [p.id]);
    await notify(p.business_id, "video_ready", `Your video "${p.title}" is ready. Check it and rate it.`, `/projects/${p.id}`);
  } else if (run.setting === "review_first") {
    // FR-31.18: lands in the suite as "Awaiting approval"; the owner is the human check.
    await q("UPDATE final_videos SET publish_state = 'awaiting_approval', expires_at = now() + ($2 || ' days')::interval WHERE id = $1", [fvId, String(LIMITS.reviewFirstExpiryDays)]);
    await q("UPDATE storyboard_versions SET state = 'complete' WHERE id = $1", [fv.storyboard_version_id]);
    await q("UPDATE projects SET status = 'complete', updated_at = now() WHERE id = $1", [p.id]);
    await q("UPDATE automation_runs SET outcome = 'awaiting_approval' WHERE id = $1", [run.id]);
    await notify(p.business_id, "awaiting_approval", "A new scheduled video is awaiting your approval.", `/projects/${p.id}`);
  } else {
    // Auto-post: no reviewer step. A video that passed its technical check goes straight to the
    // final checks and posting; only major problems (failed renders, failed technical checks) reach the Review tab.
    await q("UPDATE storyboard_versions SET state = 'complete' WHERE id = $1", [fv.storyboard_version_id]);
    await q("UPDATE projects SET status = 'complete', updated_at = now() WHERE id = $1", [p.id]);
    const { approveForPosting } = await import("./publish");
    await approveForPosting(fvId, "auto_post", { passed: true, detail: "passed its technical check; no reviewer step", by: "auto-post" });
  }
  await audit("assembly", "video.delivered", "final_video", fvId, { origin: p.origin, setting: run?.setting ?? null });
  return one<FinalVideo>("SELECT * FROM final_videos WHERE id = $1", [fvId]);
}

export async function latestFinalVideo(projectId: string): Promise<FinalVideo | null> {
  return maybe<FinalVideo>("SELECT * FROM final_videos WHERE project_id = $1 ORDER BY created_at DESC LIMIT 1", [projectId]);
}

export async function recordExport(fvId: string, actor: string): Promise<void> {
  await q("UPDATE final_videos SET export_count = export_count + 1 WHERE id = $1", [fvId]);
  await audit(actor, "video.exported", "final_video", fvId);
}

