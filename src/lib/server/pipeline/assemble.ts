// Assembly orchestration and delivery (v3 FR-23, FR-24, FR-29, FR-32, FR-31.18, FR-31.22;
// v4 AM4-1, AM4-6, AM4-7, AM4-8, AM4-11, AM4-13).
import { ensureVideoMusic, musicForVideo, waitingForMusic, type TrackRow } from "../music";
import fs from "node:fs";
import path from "node:path";
import { postingDecision, technicalCheck } from "../../core/automation-rules";
import { normalizeCaptionStyle, type CaptionStyle } from "../../core/caption-style";
import { type DetailSources } from "../../core/details";
import { isPromotionValid } from "../../core/facts";
import { postTiming, fmtInZone } from "../../core/schedule";
import { planOverlays, speechWindows, VOICE_LEAD_S, VOICE_TAIL_S, type VoiceMode } from "../../core/text-plan";
import { LIMITS } from "../../core/vocab";
import { audit, logCheck, notify } from "../audit";
import { json, maybe, newId, one, q, todayIso, UserError } from "../db";
import { assembleWithFfmpeg, assembleWithShotstack, shotstackStatus, type AssemblyScene } from "../media/assembly";
import { posterFrame, probe, tmpDir } from "../media/ffmpeg";
import { getBusiness, getPromotions, type Business } from "../repo";
import { createPublicLink, localPath, putLocalFile } from "../storage";
import { ensureSceneVoice, ensureVideoVoice, quotaProblem, videoVoiceStatus, type VideoVoice, type VoiceStatus } from "../voice";
import { elevenLabsConfigured } from "../voice/elevenlabs";
import { effectiveVoiceMode, voiceFor, voiceName } from "../voice/settings";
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
  publish_state: "not_posted" | "awaiting_approval" | "approved" | "rejected" | "expired" | "posted" | "held";
  held_reason: string | null;
  expires_at: Date | null;
  approved_by: string | null;
  created_at: Date;
  // v4
  voice_status: VoiceStatus | null;
  voice_detail: string | null;
  voice_confirmed_by: string | null;
  text_mode_used: string | null;
  caption_style_used: CaptionStyle | null;
  music_used: Record<string, unknown> | null;
  voice_used: Record<string, unknown> | null;
  qa_verdict: "pass" | "borderline" | "fail" | "error" | "skipped" | null;
  qa_detail: string | null;
  revision: number;
  reminder_sent_at: Date | null;
  /** The voiceover mode this video was made with. */
  voice_mode_used: "continuous" | "per_scene" | null;
}

async function lockProject(projectId: string): Promise<boolean> {
  const r = await q("UPDATE projects SET lock_until = now() + interval '10 minutes' WHERE id = $1 AND (lock_until IS NULL OR lock_until < now()) RETURNING id", [projectId]);
  return r.length > 0;
}

async function unlockProject(projectId: string) {
  await q("UPDATE projects SET lock_until = NULL WHERE id = $1", [projectId]);
}

/** AM4-8: every automatic video, and (as a warning, Q9) manual videos when the owner keeps it on. */
export function needsVisualQa(p: Pick<Project, "origin">, b: Pick<Business, "qa_manual">): boolean {
  if (process.env.VISUAL_QA === "off") return false;
  return p.origin === "auto" || b.qa_manual;
}

/** Moves rendering versions forward: to the visual check, to assembly, or to a person when a scene is stuck. */
export async function advanceVersions(now = new Date()): Promise<number> {
  const versions = await q<Version & { origin: string; business_id: string; project_status: string; run_outcome: string | null }>(
    `SELECT v.*, p.origin, p.business_id, p.status AS project_status, r.outcome AS run_outcome FROM storyboard_versions v JOIN projects p ON p.id = v.project_id
     LEFT JOIN automation_runs r ON r.id = p.run_id
     WHERE v.state = 'rendering' AND p.deleted_at IS NULL AND p.status <> 'qa' ORDER BY v.created_at LIMIT 20`,
  );
  let n = 0;
  for (const v of versions) {
    const scenes = await getScenes(v.id);
    const inFlight = scenes.some((s) => s.render_status === "queued" || s.render_status === "rendering" || s.render_status === "pending");
    const stuck = scenes.filter((s) => s.render_status === "needs_review" || s.render_status === "failed");
    const proj = await one<Project>("SELECT * FROM projects WHERE id = $1", [v.project_id]);
    if (inFlight) {
      // Compose the video's music while its scenes are animated, so it is usually ready with the clips.
      await ensureVideoMusic(proj, v.music_mood, scenes.reduce((t, s) => t + Number(s.duration_s), 0)).catch((e) => console.warn("[music]", String(e)));
      continue;
    }
    // Clips are done; give a composed track a few minutes to finish before using the library instead.
    if (!stuck.length && (await waitingForMusic(proj, v.music_mood, now))) continue;
    if (stuck.length && v.run_outcome === "cancelled") {
      // AM4-1: Off cancelled the queued jobs; this video is stopped, not a Review-tab problem.
      await q("UPDATE storyboard_versions SET state = 'failed', failure_reason = 'Automatic Mode was turned off' WHERE id = $1", [v.id]);
      await q("UPDATE projects SET status = 'failed', failure_reason = 'Automatic Mode was turned off before this video finished', updated_at = now() WHERE id = $1", [v.project_id]);
      continue;
    }
    if (stuck.length) {
      await q("UPDATE storyboard_versions SET state = 'in_review' WHERE id = $1 AND state = 'rendering'", [v.id]);
      await q("UPDATE projects SET status = 'needs_review', updated_at = now() WHERE id = $1", [v.project_id]);
      await notify(v.business_id, "needs_review", "Action needed: a scene could not be rendered on any model. Open the Review tab to re-render it or stop the video.", "/staff/review");
      n++;
      continue;
    }
    const b = await getBusiness(v.business_id);
    if (!v.qa_verdict && needsVisualQa({ origin: v.origin as Project["origin"] }, b)) {
      // Q4: the visual check is its own job step, so a slow call cannot block other videos.
      await q("UPDATE projects SET status = 'qa', updated_at = now() WHERE id = $1", [v.project_id]);
      n++;
      continue;
    }
    if (!(await lockProject(v.project_id))) continue;
    try {
      await assembleVersion(v.id, 1, { now });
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

/** The sources the on-screen details come from (AM4-11, AM4-14). */
export async function detailSourcesFor(p: Project, b: Business): Promise<DetailSources> {
  const brief = p.improved_brief;
  const promos = (await getPromotions(b.id)).filter((x) => isPromotionValid(x, todayIso()));
  const promoRef = brief?.typed_facts?.find((f) => f.ref.startsWith("promotion:"))?.ref.slice("promotion:".length);
  const promo = (promoRef && promos.find((x) => x.id === promoRef)) || (brief?.offer ? promos.find((x) => x.offer_text === brief.offer) : undefined);
  // Manual Mode may state the owner's own offer (it passed the fact validator with the owner's words).
  const offer = promo ? { text: promo.offer_text, price: promo.price } : brief?.offer && p.origin !== "auto" ? { text: brief.offer, price: "" } : null;
  return {
    offer,
    services: b.services,
    address: b.address,
    hours: b.hours,
    promotionDays: promo?.valid_days ?? [],
    cta: brief?.call_to_action ?? "",
  };
}

interface VoicedScene {
  scene: SceneRow;
  status: VoiceStatus;
  file: string | null;
  error: string | null;
}

/** AM4-6, AM4-13: every scene's voiceover through the voice service; failures are recorded, never swallowed. */
async function voiceScenes(scenes: SceneRow[], p: Project, b: Business): Promise<{ voiced: VoicedScene[]; status: VoiceStatus; detail: string | null }> {
  const voice = voiceFor(p.voice, b.voice);
  const quota = await quotaProblem(scenes.filter((s) => !s.voiceover_hash).map((s) => s.voiceover));
  const voiced = await Promise.all(
    scenes.map(async (s): Promise<VoicedScene> => {
      if (quota && s.voiceover.trim()) {
        await q("UPDATE scenes SET voice_status = 'failed', voice_error = $2 WHERE id = $1", [s.id, quota]);
        return { scene: s, status: "failed", file: null, error: quota };
      }
      const r = await ensureSceneVoice(s, { businessId: b.id, projectId: p.id, voice });
      return { scene: s, status: r.status, file: r.localFile, error: r.error };
    }),
  );
  const status = videoVoiceStatus(voiced.map((v) => v.status));
  const problems = voiced.filter((v) => v.error).map((v) => `scene ${v.scene.scene_order}: ${v.error}`);
  return { voiced, status, detail: problems.length ? problems.join("; ").slice(0, 1000) : null };
}

/** The voiceover mode for a project: its own choice, else the business default (continuous). */
export function voiceModeFor(p: Pick<Project, "voice_mode">, b: Pick<Business, "voice">): VoiceMode {
  return effectiveVoiceMode(p.voice_mode, b.voice);
}

/** Continuous mode: the scene lines read as one script, in one take, across the whole video. */
async function voiceVideo(scenes: SceneRow[], p: Project, b: Business, totalS: number): Promise<VideoVoice> {
  const script = [...scenes].sort((a, c) => a.scene_order - c.scene_order).map((s) => s.voiceover.trim()).filter(Boolean).join(" ");
  return ensureVideoVoice({ script, maxMs: Math.round((totalS - VOICE_LEAD_S - VOICE_TAIL_S) * 1000), businessId: b.id, projectId: p.id, voice: voiceFor(p.voice, b.voice) });
}

export async function assembleVersion(versionId: string, attempt = 1, opts: { style?: CaptionStyle; now?: Date; reason?: string } = {}): Promise<FinalVideo> {
  const now = opts.now ?? new Date();
  const v = await one<Version>("SELECT * FROM storyboard_versions WHERE id = $1", [versionId]);
  const p = await one<Project>("SELECT * FROM projects WHERE id = $1", [v.project_id]);
  const b = await getBusiness(p.business_id);
  const scenes = await getScenes(versionId);
  const planned = scenes.reduce((s, x) => s + Number(x.duration_s), 0);
  // The business text mode and style apply to every video, automatic ones included; a restyle overrides them.
  // A style chosen for this video (restyle or advanced editor) carries over to its later versions.
  const style = opts.style ?? normalizeCaptionStyle(p.text_style ?? b.caption_style);
  await q("UPDATE projects SET status = 'assembling', updated_at = now() WHERE id = $1", [p.id]);
  // revision counts owner changes (restyle, retry voiceover); a technical-check reassembly keeps it.
  const prev = await one<{ n: number }>("SELECT COALESCE(MAX(revision), 0)::int AS n FROM final_videos WHERE project_id = $1", [p.id]);
  // A version made in the advanced editor is an owner change, like a restyle (it never auto-posts).
  const editorFirst = v.source === "editor" && !(await maybe("SELECT 1 FROM final_videos WHERE storyboard_version_id = $1", [versionId]));
  const revision = opts.reason || editorFirst ? Number(prev.n) + 1 : Math.max(1, Number(prev.n));
  const voiceMode = voiceModeFor(p, b);
  const fvId = newId("fv_");
  await q(
    `INSERT INTO final_videos (id, project_id, storyboard_version_id, planned_duration_s, assembly_attempt, assembly_status, caption, hashtags, text_mode_used, caption_style_used, qa_verdict, qa_detail, revision, voice_mode_used)
     VALUES ($1,$2,$3,$4,$5,'running',$6,$7,$8,$9,$10,$11,$12,$13)`,
    [fvId, p.id, versionId, planned, attempt, v.caption, json(v.hashtags), style.text_mode, json(style), v.qa_verdict ?? "skipped", v.qa_detail, revision, voiceMode],
  );
  try {
  let voiced: VoicedScene[] = [];
  let videoVoice: VideoVoice | null = null;
  let voiceStatus: VoiceStatus;
  let voiceDetail: string | null;
  if (voiceMode === "continuous") {
    videoVoice = await voiceVideo(scenes, p, b, planned);
    voiceStatus = videoVoice.status;
    voiceDetail = videoVoice.error;
  } else {
    ({ voiced, status: voiceStatus, detail: voiceDetail } = await voiceScenes(scenes, p, b));
  }
  const usedVoice = voiceFor(p.voice, b.voice);
  await q("UPDATE final_videos SET voice_status = $2, voice_detail = $3, voice_used = $4 WHERE id = $1", [fvId, voiceStatus, voiceDetail, json({ voice_id: usedVoice.voice_id, name: voiceName(usedVoice.voice_id), style: usedVoice.style, speed: usedVoice.speed })]);
  const brand = b.brand_colors[0] ?? null;
  const ordered = [...scenes].sort((a, c) => a.scene_order - c.scene_order);
  const windows = videoVoice?.localFile && videoVoice.durationMs ? speechWindows(ordered.map((s) => s.voiceover), videoVoice.durationMs, videoVoice.words) : null;
  const overlays = planOverlays(scenes.map((s) => ({ ...s, duration_s: Number(s.duration_s) })), style, brand, await detailSourcesFor(p, b), { voiceMode, windows });
  const aScenes: AssemblyScene[] = await Promise.all(
    scenes.map(async (s) => {
      const asset = await one<{ crop_path: string }>("SELECT crop_path FROM assets WHERE id = $1", [s.background_asset_id]);
      return {
        order: s.scene_order,
        durationS: Number(s.duration_s),
        treatment: s.treatment,
        clipFile: s.clip_path ? await localPath(s.clip_path) : null,
        photoFile: await localPath(asset.crop_path),
        onScreenText: s.on_screen_text,
        voiceover: s.voiceover,
        voiceoverFile: voiced.find((x) => x.scene.id === s.id)?.file ?? null,
      };
    }),
  );
  const logo = b.logo_path ? await localPath(b.logo_path).catch(() => null) : null;
  const music = await musicForVideo(p, v.music_mood);
  await q("UPDATE final_videos SET music_used = $2 WHERE id = $1", [fvId, json({ ...music.used, ...music.mix })]);
  const scenesWithText = scenes.filter((s) => s.voiceover.trim()).length;
  const voiceCheck = { scenesWithText, scenesWithAudio: videoVoice ? (videoVoice.localFile ? scenesWithText : 0) : aScenes.filter((s) => s.voiceover.trim() && s.voiceoverFile).length };
  const voiceTrack = videoVoice?.localFile ? { file: videoVoice.localFile, startS: VOICE_LEAD_S } : null;

  if (process.env.SHOTSTACK_API_KEY) {
    try {
      const withUrls = [];
      for (const s of aScenes) {
        const sc = scenes.find((x) => x.scene_order === s.order)!;
        const asset = await one<{ crop_path: string }>("SELECT crop_path FROM assets WHERE id = $1", [sc.background_asset_id]);
        const vo = await maybe<{ voiceover_path: string | null }>("SELECT voiceover_path FROM scenes WHERE id = $1", [sc.id]);
        // Public links outlive the Shotstack render (6 hours).
        withUrls.push({
          ...s,
          clipUrl: sc.clip_path ? (await createPublicLink(sc.clip_path, 6 * 3600)).url : null,
          photoUrl: (await createPublicLink(asset.crop_path, 6 * 3600)).url,
          voiceoverUrl: s.voiceoverFile && vo?.voiceover_path ? (await createPublicLink(vo.voiceover_path, 6 * 3600)).url : null,
        });
      }
      const { renderId } = await assembleWithShotstack({
        scenes: withUrls,
        logoUrl: b.logo_path ? (await createPublicLink(b.logo_path, 6 * 3600)).url : null,
        musicUrl: music.url ?? (music.storagePath ? (await createPublicLink(music.storagePath, 6 * 3600)).url : null),
        musicMix: music.mix,
        overlays,
        voiceTrackUrl: videoVoice?.storagePath ? { url: (await createPublicLink(videoVoice.storagePath, 6 * 3600)).url, startS: VOICE_LEAD_S } : null,
      });
      await q("UPDATE final_videos SET assembly_id = $2, technical_check_detail = $3 WHERE id = $1", [fvId, renderId, json({ voice: voiceCheck })]);
      return one<FinalVideo>("SELECT * FROM final_videos WHERE id = $1", [fvId]);
    } catch (e) {
      await audit("assembly", "shotstack.failed_using_ffmpeg", "final_video", fvId, { error: String(e) });
    }
  }

  const dir = tmpDir("rample-out-");
  let check: { passed: boolean; failures: string[] };
  try {
    const out = path.join(dir, "final.mp4");
    await assembleWithFfmpeg({ scenes: aScenes, logoFile: logo, music: { file: music.file, mix: music.mix }, outFile: out, overlays, voiceTrack });
    check = await storeAndProbe(fvId, out, dir, p, planned, voiceCheck);
  } catch (e) {
    const failure = `assembly error: ${String(e).slice(0, 300)}`;
    await q("UPDATE final_videos SET assembly_status = 'failed', technical_check_detail = $2 WHERE id = $1", [fvId, json({ failures: [failure] })]);
    check = { passed: false, failures: [failure] };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  return afterTechnicalCheck(fvId, check, attempt, now);
  } catch (err) {
    // Anything that stops the assembly early (a missing clip, a voice error) must not leave
    // this video "running" forever, which would keep the editor locked.
    await q("UPDATE final_videos SET assembly_status = 'failed', technical_check_detail = $2 WHERE id = $1 AND assembly_status = 'running'", [fvId, json({ failures: [`assembly error: ${String(err).slice(0, 300)}`] })]);
    throw err;
  }
}

async function storeAndProbe(fvId: string, file: string, dir: string, p: Project, planned: number, voice: { scenesWithText: number; scenesWithAudio: number }): Promise<{ passed: boolean; failures: string[] }> {
  const stored = await putLocalFile(`businesses/${p.business_id}/videos/${fvId}.mp4`, file);
  const poster = path.join(dir, `${fvId}.jpg`);
  await posterFrame(file, poster).catch(() => undefined);
  const posterStored = fs.existsSync(poster) ? await putLocalFile(`businesses/${p.business_id}/videos/${fvId}.jpg`, poster) : null;
  const pr = await probe(file);
  await q("UPDATE final_videos SET file_path = $2, poster_path = $3, duration_s = $4, assembly_status = 'done' WHERE id = $1", [fvId, stored, posterStored, pr.durationS]);
  // AM4-6: the check fails when any scene with voiceover text has no voiceover audio.
  return technicalCheck(pr, planned, 0.5, voice);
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
    const voice = (fv.technical_check_detail as { voice?: { scenesWithText: number; scenesWithAudio: number } }).voice;
    check = await storeAndProbe(fv.id, f, dir, p, Number(fv.planned_duration_s), voice ?? { scenesWithText: 0, scenesWithAudio: 0 });
  } catch (e) {
    await q("UPDATE final_videos SET assembly_status = 'failed' WHERE id = $1", [fv.id]);
    check = { passed: false, failures: [`Shotstack output: ${String(e).slice(0, 200)}`] };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  await afterTechnicalCheck(fv.id, check, fv.assembly_attempt);
}

/** FR-32: a failed technical check reassembles once, then a person decides. A missing voiceover goes to the owner instead (AM4-6). */
async function afterTechnicalCheck(fvId: string, check: { passed: boolean; failures: string[] }, attempt: number, now = new Date()): Promise<FinalVideo> {
  const fv = await one<FinalVideo>("SELECT * FROM final_videos WHERE id = $1", [fvId]);
  await logCheck({ finalVideoId: fvId }, "technical", check.passed, check.passed ? `duration, 1080x1920, audio and voiceover OK (attempt ${attempt})` : check.failures.join("; "));
  if (fv.qa_verdict && fv.qa_verdict !== "skipped") await logCheck({ finalVideoId: fvId }, "visual_qa", fv.qa_verdict === "pass", fv.qa_detail ?? fv.qa_verdict);
  await logCheck({ finalVideoId: fvId }, "voice", fv.voice_status !== "failed", fv.voice_status === "failed" ? `voiceover could not be generated: ${fv.voice_detail ?? ""}` : `voice ${fv.voice_status ?? "unknown"}`);
  const onlyVoice = !check.passed && fv.voice_status === "failed" && check.failures.every((f) => /voiceover audio/.test(f)) && fv.file_path;
  if (check.passed || onlyVoice) {
    // A video whose only problem is a failed voiceover is not a Review-tab problem: it goes to the owner
    // with a Retry voiceover button (AM4-6), and Auto-post is downgraded to Review first.
    await q("UPDATE final_videos SET technical_check_status = $2, technical_check_detail = $3 WHERE id = $1", [fvId, check.passed ? "passed" : "failed", json({ failures: check.failures })]);
    return deliver(fvId, now);
  }
  await q("UPDATE final_videos SET technical_check_status = 'failed', technical_check_detail = $2 WHERE id = $1", [fvId, json({ failures: check.failures })]);
  if (attempt < 2) {
    await audit("assembly", "technical_check.reassemble", "final_video", fvId, { failures: check.failures });
    // Reassembly reuses the stored clips and the cached voiceover: no credits, no characters.
    return assembleVersion(fv.storyboard_version_id, attempt + 1, { style: fv.caption_style_used ? normalizeCaptionStyle(fv.caption_style_used) : undefined, now, reason: undefined });
  }
  const p = await one<Project>("SELECT * FROM projects WHERE id = $1", [fv.project_id]);
  await q("UPDATE storyboard_versions SET state = 'in_review' WHERE id = $1", [fv.storyboard_version_id]);
  await q("UPDATE projects SET status = 'needs_review', updated_at = now() WHERE id = $1", [p.id]);
  await notify(p.business_id, "needs_review", "Action needed: a video failed its technical check twice. Open the Review tab to approve or reject it.", "/staff/review");
  return one<FinalVideo>("SELECT * FROM final_videos WHERE id = $1", [fvId]);
}

/** Older final videos of the project that never posted are replaced by the newest one. */
async function supersedeOlder(fv: FinalVideo) {
  await q(
    "UPDATE final_videos SET publish_state = 'rejected', held_reason = 'Replaced by a newer version of this video' WHERE project_id = $1 AND id <> $2 AND publish_state IN ('not_posted','awaiting_approval','held','approved')",
    [fv.project_id, fv.id],
  );
  await q("UPDATE publish_jobs SET status = 'failed', error = 'replaced by a newer version' WHERE final_video_id IN (SELECT id FROM final_videos WHERE project_id = $1 AND id <> $2) AND status IN ('queued','held') AND platform_post_id IS NULL", [fv.project_id, fv.id]);
}

/**
 * Delivery by mode once a video passes its technical check. Automatic videos
 * are decided by the owner's current setting compared with the run's (AM4-1):
 * Off holds the video, a downgrade waits for the owner, and Auto-post goes to
 * the final checks and posts at its slot (AM4-7). A failed voice, or a
 * borderline, failed or errored visual check forces Review first.
 */
export async function deliver(fvId: string, now = new Date()): Promise<FinalVideo> {
  const fv = await one<FinalVideo>("SELECT * FROM final_videos WHERE id = $1", [fvId]);
  const p = await one<Project>("SELECT * FROM projects WHERE id = $1", [fv.project_id]);
  const b = await getBusiness(p.business_id);
  await supersedeOlder(fv);
  const run = p.run_id ? await maybe<{ id: string; setting: "review_first" | "auto_post"; outcome: string | null; target_post_at: Date | null }>("SELECT id, setting, outcome, target_post_at FROM automation_runs WHERE id = $1", [p.run_id]) : null;
  await q("UPDATE storyboard_versions SET state = 'complete' WHERE id = $1", [fv.storyboard_version_id]);
  await q("UPDATE projects SET status = 'complete', updated_at = now() WHERE id = $1", [p.id]);
  if (p.origin !== "auto" || !run) {
    await notify(p.business_id, "video_ready", `Your video "${p.title}" is ready. Check it and rate it.`, `/projects/${p.id}`);
    if (fv.voice_status === "failed") await notify(p.business_id, "voice_failed", `The voiceover for "${p.title}" could not be generated. Open the video to retry the voiceover.`, `/projects/${p.id}`);
    await audit("assembly", "video.delivered", "final_video", fvId, { origin: p.origin });
    if (p.origin !== "auto" && p.autopilot && p.autopilot_post !== false && fv.revision <= 1) await autopilotPost(fv, p);
    return one<FinalVideo>("SELECT * FROM final_videos WHERE id = $1", [fvId]);
  }
  const { approveForPosting, holdBecauseOff, holdForOwner } = await import("./publish");
  const decision = postingDecision(run.setting, b.automatic_mode_setting, b.paused);
  if (run.outcome === "cancelled" || decision === "off") {
    await holdBecauseOff(fvId, p.id, run.id, now);
    return one<FinalVideo>("SELECT * FROM final_videos WHERE id = $1", [fvId]);
  }
  const downgrades: string[] = [];
  if (fv.voice_status === "failed") downgrades.push("voiceover could not be generated");
  if (fv.voice_status === "builtin" && elevenLabsConfigured()) downgrades.push("the backup voice was used because the chosen voice failed");
  if (fv.qa_verdict && !["pass", "skipped"].includes(fv.qa_verdict)) downgrades.push(fv.qa_verdict === "error" ? "the visual check could not run" : `the visual check needs a person (${fv.qa_detail ?? fv.qa_verdict})`);
  if (fv.revision > 1) downgrades.push("this video was changed after the automatic approval");
  if (decision === "review_first" || downgrades.length) {
    if (run.setting === "auto_post" && downgrades.length) await logCheck({ finalVideoId: fvId, runId: run.id }, "automatic_mode", false, `Auto-post downgraded to Review first: ${downgrades.join("; ")}`);
    const reason = downgrades.length ? `${downgrades.join("; ")}. Give it a thumbs up to post` : "Give it a thumbs up to post";
    await holdForOwner(fvId, reason[0].toUpperCase() + reason.slice(1), now);
    if (fv.voice_status === "failed") await notify(p.business_id, "voice_failed", "The voiceover for an automatic video could not be generated, so it is waiting for you. Open it to retry the voiceover.", `/projects/${p.id}`);
    if (downgrades.length) await audit("assembly", "autopost.downgraded", "final_video", fvId, { reasons: downgrades });
    return one<FinalVideo>("SELECT * FROM final_videos WHERE id = $1", [fvId]);
  }
  // Auto-post: posts at its slot; a late video posts inside the 6-hour grace window, else at the next slot.
  const { scheduleFor } = await import("./automation");
  const sched = await scheduleFor(b);
  const timing = postTiming(now, run.target_post_at ? new Date(run.target_post_at) : null, sched);
  const postAt = timing.action === "wait" ? timing.until : timing.action === "late" ? timing.nextSlot : null;
  const r = await approveForPosting(fvId, "auto_post", { passed: true, detail: "passed its technical check; no reviewer step", by: "auto-post" }, { postAt, now });
  if (r.queued && timing.action === "late") {
    await q("UPDATE final_videos SET held_reason = $2 WHERE id = $1", [fvId, `${timing.reason} (${fmtInZone(timing.nextSlot, sched.timezone)}).`]);
    await notify(p.business_id, "held", `${timing.reason}: ${fmtInZone(timing.nextSlot, sched.timezone)}.`, `/projects/${p.id}`);
  }
  await audit("assembly", "video.delivered", "final_video", fvId, { origin: p.origin, setting: run.setting, post_at: postAt?.toISOString() ?? "now" });
  return one<FinalVideo>("SELECT * FROM final_videos WHERE id = $1", [fvId]);
}

/**
 * "Create & post automatically": the owner acknowledged the heads-up on the Create page, so a
 * finished video that passed its technical check is queued to post with the usual final checks.
 * Only the first delivery posts (never a restyle or retry), and a video without its voiceover
 * stays with the owner. If a final check fails, the video is held with the reason, as for any post.
 */
async function autopilotPost(fv: FinalVideo, p: Project): Promise<void> {
  if (fv.voice_status === "failed" || !["passed", "person_approved"].includes(fv.technical_check_status)) return;
  const earlier = await maybe<{ id: string }>("SELECT pj.id FROM publish_jobs pj JOIN final_videos f ON f.id = pj.final_video_id WHERE f.project_id = $1 LIMIT 1", [p.id]);
  if (earlier) return;
  const { approveForPosting } = await import("./publish");
  try {
    const r = await approveForPosting(fv.id, "manual", { passed: true, detail: "owner acknowledged the heads-up and chose Create & post automatically", by: "autopilot" });
    await audit("autopilot", r.queued ? "autopilot.queued" : "autopilot.held", "final_video", fv.id);
  } catch (e) {
    // Delivery has already succeeded; the owner can still post from the video page.
    await audit("autopilot", "autopilot.error", "final_video", fv.id, { error: String(e).slice(0, 300) });
  }
}

export async function latestFinalVideo(projectId: string): Promise<FinalVideo | null> {
  return maybe<FinalVideo>("SELECT * FROM final_videos WHERE project_id = $1 ORDER BY created_at DESC, revision DESC LIMIT 1", [projectId]);
}

/** The newest video that was actually made (a failed re-assembly after it does not count). */
export async function latestMadeVideo(projectId: string): Promise<FinalVideo | null> {
  return maybe<FinalVideo>("SELECT * FROM final_videos WHERE project_id = $1 AND file_path IS NOT NULL ORDER BY created_at DESC, revision DESC LIMIT 1", [projectId]);
}

export async function recordExport(fvId: string, actor: string): Promise<void> {
  await q("UPDATE final_videos SET export_count = export_count + 1 WHERE id = $1", [fvId]);
  await audit(actor, "video.exported", "final_video", fvId);
}

async function reassemblable(projectId: string, businessId: string) {
  const p = await one<Project>("SELECT * FROM projects WHERE id = $1 AND business_id = $2 AND deleted_at IS NULL", [projectId, businessId]).catch(() => null);
  if (!p) throw new UserError("Project not found.");
  const fv = await latestMadeVideo(projectId);
  if (!fv || !fv.file_path) throw new UserError("There is no finished video to change yet.");
  if (fv.publish_state === "posted") throw new UserError("This video is already posted.");
  const scenes = await getScenes(fv.storyboard_version_id);
  if (scenes.some((s) => !s.clip_path)) throw new UserError("Some clips are missing, so this video cannot be re-assembled.");
  return { p, fv };
}

/**
 * AM4-11 restyle without re-rendering: a new final video from the stored clips
 * and cached voiceover. No render job, no provider credits, no voice characters.
 */
export async function restyleVideo(projectId: string, businessId: string, actor: string, change: Partial<CaptionStyle>): Promise<FinalVideo> {
  const { fv } = await reassemblable(projectId, businessId);
  const b = await getBusiness(businessId);
  const base = fv.caption_style_used ? normalizeCaptionStyle(fv.caption_style_used) : normalizeCaptionStyle(b.caption_style);
  const style = normalizeCaptionStyle({ ...base, ...change });
  await q("UPDATE projects SET text_style = $2 WHERE id = $1", [projectId, json(style)]);
  await audit(actor, "video.restyled", "project", projectId, { style });
  return assembleVersion(fv.storyboard_version_id, 1, { style, reason: "restyle" });
}

/**
 * New music for a finished video (a track, a mood, no music, or the mix). Only the
 * sound changes: the clips, voiceover and words are reused, so no scene is re-made.
 */
export async function remixMusic(projectId: string, businessId: string, actor: string, music: Record<string, unknown> | null): Promise<FinalVideo> {
  const { fv } = await reassemblable(projectId, businessId);
  await q("UPDATE projects SET music = $2 WHERE id = $1", [projectId, music ? json(music) : null]);
  await audit(actor, "video.music_changed", "project", projectId, { music });
  const style = fv.caption_style_used ? normalizeCaptionStyle(fv.caption_style_used) : undefined;
  return assembleVersion(fv.storyboard_version_id, 1, { style, reason: "music" });
}

/** A composed track that was made for a finished video replaces its music as soon as it is ready. */
export async function applyComposedTrack(row: TrackRow): Promise<void> {
  if (!row.project_id) return;
  const p = await maybe<Project>("SELECT * FROM projects WHERE id = $1 AND deleted_at IS NULL", [row.project_id]);
  const fv = p ? await latestMadeVideo(p.id) : null;
  if (!p || !fv?.file_path || fv.publish_state === "posted") return;
  if (["rendering", "assembling", "qa"].includes(p.status) || !(await lockProject(p.id))) {
    // Busy right now: keep the track chosen so the next assembly uses it.
    await q("UPDATE projects SET music = $2 WHERE id = $1", [p.id, json({ ...(p.music ?? {}), mode: "track", track_id: row.id })]);
    return;
  }
  try {
    await remixMusic(p.id, p.business_id, "music", { ...(p.music ?? {}), mode: "track", track_id: row.id });
  } finally {
    await unlockProject(p.id);
  }
}

/** AM4-6: "Retry voiceover" re-synthesizes the failed lines and re-assembles; clips are reused. */
export async function retryVoiceover(projectId: string, businessId: string, actor: string): Promise<FinalVideo> {
  const { fv } = await reassemblable(projectId, businessId);
  if (fv.voice_status !== "failed" && fv.voice_status !== "builtin") throw new UserError("The voiceover is fine; there is nothing to retry.");
  await q("UPDATE scenes SET voice_status = NULL, voice_error = NULL, voiceover_hash = NULL, voiceover_path = NULL WHERE storyboard_version_id = $1 AND voice_status IN ('failed','builtin')", [fv.storyboard_version_id]);
  await audit(actor, "voiceover.retry", "project", projectId);
  const style = fv.caption_style_used ? normalizeCaptionStyle(fv.caption_style_used) : undefined;
  return assembleVersion(fv.storyboard_version_id, 1, { style, reason: "retry voiceover" });
}

/** AM4-6: the owner confirms posting a manual video without its voiceover. */
export async function confirmNoVoice(fvId: string, actor: string): Promise<void> {
  await q("UPDATE final_videos SET voice_confirmed_by = $2 WHERE id = $1", [fvId, actor]);
  await audit(actor, "voiceover.skip_confirmed", "final_video", fvId);
}

export { LIMITS };
