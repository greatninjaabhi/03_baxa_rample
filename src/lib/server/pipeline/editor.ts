// Advanced editor (after a video is made). Only what changes is redone:
// - caption and hashtags: saved, nothing re-assembled;
// - text style, on-screen text, voiceover text or voiceover mode: re-assembled from
//   the clips already rendered (no video credits; the voice is re-read only when its
//   words or mode change);
// - a scene with a new description, photo or duration, or a "redo": only that scene
//   is re-animated, every other scene keeps its clip.
// "Ask Rample" turns a plain request into such a change with one Claude call, shows
// what it will do and what it costs, and applies it when the owner says so.
import { normalizeCaptionStyle, type CaptionStyle } from "../../core/caption-style";
import type { EditPlan } from "../../core/schemas";
import type { VoiceMode } from "../../core/text-plan";
import { getAi } from "../ai";
import { audit } from "../audit";
import { json, maybe, one, q, UserError } from "../db";
import { getAdapter } from "../providers";
import { getBusiness, getRegistry } from "../repo";
import { assembleVersion, latestFinalVideo, voiceModeFor, type FinalVideo } from "./assemble";
import { businessContext, eligibleAssetSummaries } from "./context";
import { startRender } from "./render";
import { changesPicture, editRenderedVersion, getProject, getScenes, latestVersion, type EditorSceneChange, type Project, type SceneRow, type Version } from "./storyboard";
import { editCaption } from "./feedback";
import { normalizeVideoMusic, type Mood, type VideoMusic } from "../../core/music";
import { listTracks, startComposition } from "../music";
import { normalizeVideoVoice, voiceFor, voiceName, VETTED_VOICES, VOICE_STYLE_LABEL, type VideoVoiceChoice, type VoiceSettings } from "../voice/settings";

export interface EditorContext {
  p: Project;
  fv: FinalVideo | null;
  base: Version | null;
  scenes: SceneRow[];
  voiceMode: VoiceMode;
  style: CaptionStyle;
  /** Why the video cannot be edited right now (null when it can). */
  locked: string | null;
  /** The voice this video is read with, and its own choice (null follows the business voice). */
  voice: VoiceSettings;
  videoVoice: VideoVoiceChoice | null;
}

export async function editorContext(projectId: string, businessId: string): Promise<EditorContext> {
  const p = await getProject(projectId, businessId);
  const b = await getBusiness(businessId);
  const newest = await latestFinalVideo(projectId);
  // The editor works on (and previews) the newest video that is actually made.
  const fv = newest?.file_path
    ? newest
    : await maybe<FinalVideo>("SELECT * FROM final_videos WHERE project_id = $1 AND file_path IS NOT NULL ORDER BY created_at DESC, revision DESC LIMIT 1", [projectId]);
  const base = fv ? await maybe<Version>("SELECT * FROM storyboard_versions WHERE id = $1", [fv.storyboard_version_id]) : null;
  const scenes = base ? await getScenes(base.id) : [];
  const latest = await latestVersion(projectId);
  const working =
    ["rendering", "assembling", "qa"].includes(p.status) ||
    newest?.assembly_status === "running" ||
    (p.status === "storyboard" && latest !== null && ["approved", "rendering"].includes(latest.state));
  let locked: string | null = null;
  if (!fv?.file_path || !base) locked = working ? "Rample is making this video. The advanced editor opens once it is done." : "The advanced editor opens once the video is made.";
  else if (working) locked = "Rample is still making the last change. The editor unlocks when it is done.";
  else if (latest?.state === "in_review" || p.status === "needs_review") locked = "This video is waiting in the Review tab. Fix it there first.";
  else if (scenes.some((s) => !s.clip_path)) locked = "Some scenes of this video have no clip yet.";
  const style = normalizeCaptionStyle(fv?.caption_style_used ?? p.text_style ?? b.caption_style);
  return { p, fv, base, scenes, voiceMode: voiceModeFor(p, b), style, locked, voice: voiceFor(p.voice, b.voice), videoVoice: normalizeVideoVoice(p.voice) };
}

export interface EditorChange {
  scenes?: EditorSceneChange[];
  voiceMode?: VoiceMode;
  style?: Partial<CaptionStyle>;
  caption?: { caption: string; hashtags: string };
  /** This video's voice and mood (null: follow the business voice). */
  voice?: VideoVoiceChoice | null;
  /** This video's music choice (null: follow the business settings), and/or a new AI track to compose. */
  music?: { set?: VideoMusic | null; compose?: Mood | null };
  note: string;
}

export interface EditorResult {
  /** What happens next: nothing to do, saved only, re-assembly only, or some scenes re-animate. */
  kind: "none" | "saved" | "reassemble" | "render" | "composing";
  rerender: number[];
  /** For the action: re-assemble in the background after answering. */
  reassemble?: { versionId: string; style: CaptionStyle };
}

/** Keeps only the fields that really differ from the current scene, so nothing is redone for nothing. */
function realChanges(scenes: SceneRow[], changes: EditorSceneChange[]): EditorSceneChange[] {
  const out: EditorSceneChange[] = [];
  for (const c of changes) {
    const s = scenes.find((x) => x.scene_order === c.scene_order);
    if (!s) throw new UserError(`There is no scene ${c.scene_order}.`);
    const d: EditorSceneChange = { scene_order: c.scene_order };
    if (c.voiceover !== undefined && c.voiceover.trim() !== s.voiceover.trim()) d.voiceover = c.voiceover.trim();
    if (c.on_screen_text !== undefined && c.on_screen_text.trim() !== s.on_screen_text.trim()) d.on_screen_text = c.on_screen_text.trim();
    if (c.duration_s !== undefined && Number.isFinite(c.duration_s) && Number(c.duration_s) !== Number(s.duration_s)) d.duration_s = Number(c.duration_s);
    if (c.motion_prompt !== undefined && c.motion_prompt.trim() && changesPicture(s, { scene_order: c.scene_order, motion_prompt: c.motion_prompt })) d.motion_prompt = c.motion_prompt.trim();
    if (c.background_asset_id && c.background_asset_id !== s.background_asset_id) d.background_asset_id = c.background_asset_id;
    if (c.redo) d.redo = true;
    if (Object.keys(d).length > 1) out.push(d);
  }
  return out;
}

/**
 * Applies an editor change the cheapest way (see the top of this file). Scene
 * changes make a new version that is rendered at once (only re-animated scenes
 * cost credits); style and voiceover-mode changes re-assemble the current version.
 * The new video never auto-posts: it waits for the owner (deliver(), revision > 1).
 */
export async function applyEditorChange(projectId: string, businessId: string, actor: string, change: EditorChange): Promise<EditorResult> {
  const ctx = await editorContext(projectId, businessId);
  if (ctx.locked) throw new UserError(ctx.locked);
  const fv = ctx.fv!;
  const base = ctx.base!;
  const scenes = realChanges(ctx.scenes, change.scenes ?? []);
  const style = change.style ? normalizeCaptionStyle({ ...ctx.style, ...change.style }) : null;
  const styleChanged = style && JSON.stringify(style) !== JSON.stringify(ctx.style);
  const modeChanged = change.voiceMode && change.voiceMode !== ctx.voiceMode;
  let captionChanged = false;
  if (change.caption && (change.caption.caption.trim() !== fv.caption.trim() || change.caption.hashtags.trim() !== fv.hashtags.join(" "))) {
    if (fv.publish_state === "posted" && !scenes.length && !styleChanged && !modeChanged) throw new UserError("This video is already posted, so its caption cannot change.");
    if (fv.publish_state !== "posted") await editCaption(fv.id, businessId, actor, change.caption.caption, change.caption.hashtags);
    await q("UPDATE storyboard_versions SET caption = $2, hashtags = $3 WHERE id = $1", [base.id, change.caption.caption.slice(0, 2200), json(change.caption.hashtags.split(/[\s,]+/).filter(Boolean).map((h) => h.replace(/^#*/, "#")).slice(0, 10))]);
    captionChanged = true;
  }
  // Music: a new choice re-assembles; a new AI track is composed first and applied when it is ready.
  const currentMusic = normalizeVideoMusic(ctx.p.music);
  const nextMusic = change.music && change.music.set !== undefined ? change.music.set : currentMusic;
  const musicChanged = JSON.stringify(nextMusic ?? null) !== JSON.stringify(currentMusic ?? null);
  if (musicChanged) await q("UPDATE projects SET music = $2, updated_at = now() WHERE id = $1", [projectId, nextMusic ? json(nextMusic) : null]);
  let composing = false;
  if (change.music?.compose) {
    await startComposition({ businessId, projectId, mood: change.music.compose, durationS: ctx.scenes.reduce((t, s) => t + Number(s.duration_s), 0), applyOnReady: true, fresh: true, actor });
    composing = true;
  }
  if (modeChanged) await q("UPDATE projects SET voice_mode = $2, updated_at = now() WHERE id = $1", [projectId, change.voiceMode]);
  // Voice and mood: the voiceover is read again; every animated scene is reused.
  const nextVoice = change.voice !== undefined ? normalizeVideoVoice(change.voice) : ctx.videoVoice;
  if (JSON.stringify(nextVoice) !== JSON.stringify(ctx.videoVoice)) await q("UPDATE projects SET voice = $2, updated_at = now() WHERE id = $1", [projectId, nextVoice ? json(nextVoice) : null]);
  // Only a change in how it actually sounds re-reads the voiceover.
  const voiceChanged = JSON.stringify(voiceFor(nextVoice, (await getBusiness(businessId)).voice)) !== JSON.stringify(ctx.voice);
  if (styleChanged) await q("UPDATE projects SET text_style = $2, updated_at = now() WHERE id = $1", [projectId, json(style)]);
  if (scenes.length) {
    const fresh = await one<Version>("SELECT * FROM storyboard_versions WHERE id = $1", [base.id]);
    const { version, rerender } = await editRenderedVersion(projectId, businessId, actor, base.id, scenes, { note: change.note, caption: { caption: fresh.caption, hashtags: fresh.hashtags } });
    await startRender(version.id, actor);
    return { kind: "render", rerender };
  }
  if (styleChanged || modeChanged || voiceChanged || (musicChanged && !composing)) {
    await q("UPDATE projects SET status = 'assembling', updated_at = now() WHERE id = $1", [projectId]);
    await audit(actor, "editor.reassemble", "project", projectId, { style: styleChanged ? style : undefined, voiceMode: modeChanged ? change.voiceMode : undefined, voice: voiceChanged ? nextVoice : undefined });
    return { kind: "reassemble", rerender: [], reassemble: { versionId: base.id, style: style ?? ctx.style } };
  }
  if (composing) return { kind: "composing", rerender: [] };
  return { kind: captionChanged ? "saved" : "none", rerender: [] };
}

/** Runs after the response: the new video from the clips already rendered. */
export async function reassembleForEditor(versionId: string, style: CaptionStyle): Promise<void> {
  try {
    await assembleVersion(versionId, 1, { style, reason: "editor" });
  } catch (e) {
    const v = await maybe<{ project_id: string }>("SELECT project_id FROM storyboard_versions WHERE id = $1", [versionId]);
    if (v) await q("UPDATE projects SET status = 'complete', failure_reason = $2 WHERE id = $1 AND status = 'assembling'", [v.project_id, `The change could not be applied: ${String(e).slice(0, 300)}`]);
  }
}

// ------------------------------------------------------------- Ask Rample

export interface PendingEdit {
  instruction: string;
  plan: EditPlan;
  /** Scenes that would be re-animated, with the estimated cost of each. */
  rerender: { scene_order: number; cost: number }[];
  created_at: string;
}

/** Plans the owner's request (one Claude call) and keeps it for review; nothing changes yet. */
export async function planEdit(projectId: string, businessId: string, actor: string, instruction: string): Promise<PendingEdit> {
  const text = instruction.trim();
  if (!text) throw new UserError("Describe the change you want.");
  if (text.length > 600) throw new UserError("Keep the request under 600 characters.");
  const ctx = await editorContext(projectId, businessId);
  if (ctx.locked) throw new UserError(ctx.locked);
  const fv = ctx.fv!;
  const assets = await eligibleAssetSummaries(businessId);
  const plan = await getAi().planEdit({
    business: await businessContext(businessId),
    assets,
    instruction: text,
    video: {
      voice_mode: ctx.voiceMode,
      caption: fv.caption,
      hashtags: fv.hashtags,
      text_style: ctx.style as unknown as Record<string, unknown>,
      voice: {
        current: { voice_id: ctx.voice.voice_id, name: voiceName(ctx.voice.voice_id), style: ctx.voice.style, speed: ctx.voice.speed },
        voices: VETTED_VOICES.map((v) => ({ voice_id: v.id, name: v.name, description: v.description })),
        moods: Object.keys(VOICE_STYLE_LABEL),
      },
      music: {
        current: (fv.music_used as Record<string, unknown> | null) ?? null,
        tracks: (await listTracks(businessId, { projectId })).filter((t) => t.status === "ready").map((t) => ({ track_id: t.id, title: t.title, mood: t.mood, kind: t.group })),
      },
      scenes: ctx.scenes.map((s) => ({ scene_order: s.scene_order, role: s.role, duration_s: Number(s.duration_s), voiceover: s.voiceover, on_screen_text: s.on_screen_text, description: s.motion_prompt, background_asset_id: s.background_asset_id })),
    },
  });
  // Keep only scenes that exist and photos the owner may use.
  const allowed = new Set(assets.map((a) => a.id));
  plan.scenes = plan.scenes.filter((s) => ctx.scenes.some((x) => x.scene_order === s.scene_order)).map((s) => ({ ...s, background_asset_id: s.background_asset_id && allowed.has(s.background_asset_id) ? s.background_asset_id : null }));
  const registry = await getRegistry();
  const rerender = plan.scenes
    .filter((c) => {
      const s = ctx.scenes.find((x) => x.scene_order === c.scene_order)!;
      return changesPicture(s, { scene_order: c.scene_order, redo: c.redo, duration_s: c.duration_s ?? undefined, motion_prompt: c.new_description ?? undefined, background_asset_id: c.background_asset_id ?? undefined });
    })
    .map((c) => {
      const s = ctx.scenes.find((x) => x.scene_order === c.scene_order)!;
      const m = registry.find((x) => x.model_id === s.model_id);
      return { scene_order: c.scene_order, cost: m ? Math.round(getAdapter().cost(m, Number(c.duration_s ?? s.duration_s)) * 100) / 100 : 0 };
    });
  const pending: PendingEdit = { instruction: text, plan, rerender, created_at: new Date().toISOString() };
  await q("UPDATE projects SET pending_edit = $2 WHERE id = $1", [projectId, json(pending)]);
  await audit(actor, "editor.planned", "project", projectId, { rerender: rerender.map((r) => r.scene_order) });
  return pending;
}

/** The owner's OK on a planned change. */
export async function applyPendingEdit(projectId: string, businessId: string, actor: string): Promise<EditorResult> {
  const p = await getProject(projectId, businessId);
  const pending = p.pending_edit as unknown as PendingEdit | null;
  if (!pending) throw new UserError("There is no planned change to apply.");
  const plan = pending.plan;
  const fv = await latestFinalVideo(projectId);
  const ts = plan.text_style;
  const style = ts ? Object.fromEntries(Object.entries(ts).filter(([, v]) => v !== null)) : undefined;
  const r = await applyEditorChange(projectId, businessId, actor, {
    note: `Ask Rample: ${pending.instruction}`.slice(0, 300),
    voiceMode: plan.voice_mode ?? undefined,
    style: style && Object.keys(style).length ? (style as EditorChange["style"]) : undefined,
    caption: plan.caption !== null || plan.hashtags !== null ? { caption: plan.caption ?? fv?.caption ?? "", hashtags: (plan.hashtags ?? fv?.hashtags ?? []).join(" ") } : undefined,
    music: musicFromPlan(plan, p),
    voice: voiceFromPlan(plan, p),
    scenes: plan.scenes.map((c) => ({
      scene_order: c.scene_order,
      voiceover: c.voiceover ?? undefined,
      on_screen_text: c.on_screen_text ?? undefined,
      duration_s: c.duration_s ?? undefined,
      motion_prompt: c.new_description ?? undefined,
      background_asset_id: c.background_asset_id ?? undefined,
      redo: c.redo || undefined,
    })),
  });
  await q("UPDATE projects SET pending_edit = NULL WHERE id = $1", [projectId]);
  return r;
}

/** The plan's voice fields applied over this video's current voice choice. */
export function voiceFromPlan(plan: EditPlan, p: { voice: Record<string, unknown> | null }): VideoVoiceChoice | null | undefined {
  const v = plan.voice;
  if (!v || (!v.voice_id && !v.style && !v.speed)) return undefined;
  const cur = normalizeVideoVoice(p.voice) ?? { voice_id: null, style: null, speed: null };
  const speed = v.speed === "slower" ? 0.9 : v.speed === "faster" ? 1.1 : v.speed === "normal" ? 1 : cur.speed;
  return normalizeVideoVoice({ voice_id: v.voice_id ?? cur.voice_id, style: v.style ?? cur.style, speed });
}

/** The plan's music fields applied over this video's current music choice. */
export function musicFromPlan(plan: EditPlan, p: { music: Record<string, unknown> | null }): EditorChange["music"] {
  const m = plan.music;
  if (!m) return undefined;
  const cur: VideoMusic = normalizeVideoMusic(p.music) ?? { mode: "auto", mood: null, track_id: null, volume: null, fade_in: null, fade_out: null, duck: null };
  const mode = m.mode ?? (m.mood && cur.mode !== "none" ? "auto" : cur.mode);
  const set: VideoMusic = {
    ...cur,
    mode,
    mood: m.mood ?? cur.mood,
    // A track only matters while the video plays a chosen track.
    track_id: mode === "track" ? (m.track_id ?? cur.track_id) : null,
    volume: m.volume ?? cur.volume,
    duck: m.duck ?? cur.duck,
  };
  if (set.mode === "track" && !set.track_id) set.mode = "auto";
  const compose = m.new_track ? (set.mood ?? "upbeat") : null;
  return { set: normalizeVideoMusic(set), compose };
}

export async function discardPendingEdit(projectId: string, businessId: string): Promise<void> {
  await getProject(projectId, businessId);
  await q("UPDATE projects SET pending_edit = NULL WHERE id = $1", [projectId]);
}

/** Estimated cost of re-animating one scene as it is. */
export async function redoCost(scene: SceneRow): Promise<number> {
  const m = (await getRegistry()).find((x) => x.model_id === scene.model_id);
  return m ? Math.round(getAdapter().cost(m, Number(scene.duration_s)) * 100) / 100 : 0;
}

