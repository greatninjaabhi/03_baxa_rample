// Music tracks and the music a video uses. See core/music.ts for the settings.
//
// Where tracks come from:
// - Starter library: original tracks shipped in assets/music.
// - Licensed tracks: MUSIC_TRACKS (team-configured URLs).
// - Uploads: the owner's own tracks (rights confirmed), stored as 44.1 kHz MP3.
// - Composed: an AI track made for one video through the Pika API (Pika Music),
//   exactly as long as the video, instrumental.
import fs from "node:fs";
import path from "node:path";
import {
  DEFAULT_MUSIC, MOOD_LABEL, MOOD_PROMPT, MOODS, STARTER_TRACKS, licensedTracks, normalizeMusicSettings, normalizeVideoMusic, resolveChoice, stablePick,
  type Mood, type MusicMix, type MusicSettings, type ResolvedChoice, type VideoMusic,
} from "../core/music";
import { audit } from "./audit";
import { config } from "./config";
import { json, maybe, newId, one, q, UserError } from "./db";
import { ffmpeg, probe, SAFE_INPUT, tmpDir } from "./media/ffmpeg";
import { getPath, hasKey, pikaRequest } from "./providers";
import { localPath, putFile, readFile, removeFile, signedUrl } from "./storage";

export interface TrackRow {
  id: string;
  business_id: string;
  project_id: string | null;
  source: "upload" | "generated";
  title: string;
  mood: string | null;
  storage_path: string | null;
  duration_s: number | null;
  status: "ready" | "generating" | "failed";
  provider_request_id: string | null;
  prompt: string | null;
  error: string | null;
  cost_usd: number;
  apply_on_ready: boolean;
  created_at: Date;
}

/** One track as the picker shows it. */
export interface TrackInfo {
  id: string;
  title: string;
  mood: Mood | null;
  group: "made" | "yours" | "starter" | "licensed";
  status: "ready" | "generating" | "failed";
  previewUrl: string | null;
  durationS: number | null;
  error?: string | null;
  projectId?: string | null;
}

/** AI composition is available when a Pika key is set. */
export const composeAvailable = () => hasKey("pika");

/** Pika Music price: $0.015 per minute of music. */
export const COMPOSE_USD_PER_MINUTE = 0.015;
/** How long a new video waits for its composed track before it uses the library instead. */
export const COMPOSE_WAIT_MS = 4 * 60_000;
/** A composition still running after this long is given up. */
export const COMPOSE_TIMEOUT_MS = 15 * 60_000;

const asMood = (m: string | null): Mood | null => ((MOODS as readonly string[]).includes(m ?? "") ? (m as Mood) : null);
const starterUrl = (file: string) => `/api/music/${file}`;

export async function businessMusic(businessId: string): Promise<MusicSettings> {
  const r = await maybe<{ music_settings: unknown }>("SELECT music_settings FROM business_profiles WHERE id = $1", [businessId]);
  return normalizeMusicSettings(r?.music_settings ?? DEFAULT_MUSIC);
}

/** Every track this business can use, grouped for the picker. */
export async function listTracks(businessId: string, opts: { projectId?: string } = {}): Promise<TrackInfo[]> {
  const rows = await q<TrackRow>(
    "SELECT * FROM music_tracks WHERE business_id = $1 AND deleted_at IS NULL AND (source = 'upload' OR project_id IS NULL OR project_id = $2 OR status = 'ready') ORDER BY created_at DESC LIMIT 60",
    [businessId, opts.projectId ?? ""],
  );
  const own: TrackInfo[] = rows
    .filter((r) => r.source === "upload" || r.status !== "failed" || r.project_id === opts.projectId)
    .map((r) => ({
      id: r.id,
      title: r.title,
      mood: asMood(r.mood),
      group: r.source === "upload" ? "yours" : "made",
      status: r.status,
      previewUrl: r.storage_path ? signedUrl(r.storage_path, 3600) : null,
      durationS: r.duration_s === null ? null : Number(r.duration_s),
      error: r.error,
      projectId: r.project_id,
    }));
  const starter: TrackInfo[] = STARTER_TRACKS.map((t) => ({ id: t.id, title: t.title, mood: t.mood, group: "starter", status: "ready", previewUrl: starterUrl(t.file), durationS: null }));
  const licensed: TrackInfo[] = licensedTracks(process.env.MUSIC_TRACKS ?? process.env.MUSIC_URL).map((t) => ({ id: t.id, title: t.title, mood: t.mood, group: "licensed", status: "ready", previewUrl: t.url, durationS: null }));
  return [...own, ...licensed, ...starter];
}

/** Where the audio for a track is: a local file (ffmpeg) and a URL (Shotstack). */
export async function trackSource(businessId: string, trackId: string): Promise<{ title: string; mood: Mood | null; file: string | null; url: string | null; source: string } | null> {
  const starter = STARTER_TRACKS.find((t) => t.id === trackId);
  if (starter) return { title: starter.title, mood: starter.mood, file: path.join(process.cwd(), "assets", "music", starter.file), url: `${config.appUrl}${starterUrl(starter.file)}`, source: "starter" };
  const lic = licensedTracks(process.env.MUSIC_TRACKS ?? process.env.MUSIC_URL).find((t) => t.id === trackId);
  if (lic) return { title: lic.title, mood: lic.mood, file: lic.url, url: lic.url, source: "licensed" };
  const row = await maybe<TrackRow>("SELECT * FROM music_tracks WHERE id = $1 AND business_id = $2 AND status = 'ready' AND storage_path IS NOT NULL", [trackId, businessId]);
  if (!row?.storage_path) return null;
  return { title: row.title, mood: asMood(row.mood), file: await localPath(row.storage_path), url: null, source: row.source, ...{ storagePath: row.storage_path } };
}

/** A library track for a mood: licensed tracks first (when the team set any for that mood), then the starter tracks. */
function libraryPick(mood: Mood, key: string): { id: string } | null {
  const lic = licensedTracks(process.env.MUSIC_TRACKS ?? process.env.MUSIC_URL).filter((t) => t.mood === mood);
  if (lic.length) return stablePick(lic, key);
  return stablePick(STARTER_TRACKS.filter((t) => t.mood === mood), key) ?? stablePick(STARTER_TRACKS, key);
}

export interface MusicForVideo {
  /** null: no music (a silent bed is used). */
  file: string | null;
  url: string | null;
  storagePath?: string | null;
  mix: MusicMix;
  used: { kind: ResolvedChoice["kind"]; track_id: string | null; title: string | null; mood: Mood; source: string | null; note?: string };
}

interface ProjectLike {
  id: string;
  business_id: string;
  music: Record<string, unknown> | null;
}

export function projectChoice(p: ProjectLike, settings: MusicSettings, planMood: string | null | undefined): ResolvedChoice {
  return resolveChoice(settings, normalizeVideoMusic(p.music), planMood);
}

/** The composed track for this video, if one exists (ready or still being made). */
async function composedFor(projectId: string, mood: Mood): Promise<TrackRow | null> {
  return maybe<TrackRow>(
    "SELECT * FROM music_tracks WHERE project_id = $1 AND source = 'generated' AND mood = $2 AND deleted_at IS NULL AND status <> 'failed' ORDER BY created_at DESC LIMIT 1",
    [projectId, mood],
  );
}

/** The music a video is assembled with, from its choice and the business settings. Never waits. */
export async function musicForVideo(p: ProjectLike, planMood: string | null | undefined): Promise<MusicForVideo> {
  const settings = await businessMusic(p.business_id);
  const c = projectChoice(p, settings, planMood);
  const mix: MusicMix = { volume: c.volume, fade_in: c.fade_in, fade_out: c.fade_out, duck: c.duck };
  const none = (note?: string): MusicForVideo => ({ file: null, url: null, mix, used: { kind: "none", track_id: null, title: null, mood: c.mood, source: null, note } });
  if (c.kind === "none") return none();
  const fromTrack = async (id: string, note?: string): Promise<MusicForVideo | null> => {
    const t = await trackSource(p.business_id, id);
    if (!t) return null;
    return { file: t.file, url: t.url, storagePath: (t as { storagePath?: string }).storagePath ?? null, mix, used: { kind: c.kind, track_id: id, title: t.title, mood: t.mood ?? c.mood, source: t.source, note } };
  };
  if (c.kind === "track" && c.track_id) {
    const t = await fromTrack(c.track_id);
    if (t) return t;
    // The chosen track was deleted: fall back to a library track for the mood.
    const lib = libraryPick(c.mood, p.id);
    return (lib && (await fromTrack(lib.id, "The chosen track is no longer available, so a library track was used."))) ?? none();
  }
  if (c.ai) {
    const made = await composedFor(p.id, c.mood);
    if (made?.status === "ready") {
      const t = await fromTrack(made.id);
      if (t) return t;
    }
  }
  const lib = libraryPick(c.mood, p.id);
  return (lib && (await fromTrack(lib.id))) ?? none();
}

/** A ready-to-use summary for the page: what this video will use. */
export async function videoMusicSummary(p: ProjectLike, planMood: string | null | undefined): Promise<{ choice: ResolvedChoice; video: VideoMusic | null; composing: TrackRow | null }> {
  const settings = await businessMusic(p.business_id);
  const choice = projectChoice(p, settings, planMood);
  const composing = await maybe<TrackRow>("SELECT * FROM music_tracks WHERE project_id = $1 AND status = 'generating' AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 1", [p.id]);
  return { choice, video: normalizeVideoMusic(p.music), composing };
}

// ------------------------------------------------------------------ composing with AI

function composePrompt(mood: Mood, businessType: string): string {
  return `${MOOD_PROMPT[mood]}. Instrumental only: no vocals, no singing, no spoken words. Background music for a short vertical video ad for a local ${businessType || "small business"}. Steady energy from start to finish, sits under a voiceover, clean ending.`;
}

/**
 * Starts composing a track for one video. Returns the existing one when a track
 * for this video and mood is already ready or being made (unless `fresh`).
 */
export async function startComposition(input: { businessId: string; projectId: string; mood: Mood; durationS: number; applyOnReady?: boolean; fresh?: boolean; actor?: string }): Promise<TrackRow> {
  if (!composeAvailable()) throw new UserError("Making new music needs the Pika API key (PIKA_API_KEY).");
  if (!input.fresh) {
    const existing = await composedFor(input.projectId, input.mood);
    if (existing) {
      if (input.applyOnReady && existing.status === "generating") await q("UPDATE music_tracks SET apply_on_ready = true WHERE id = $1", [existing.id]);
      return existing;
    }
  }
  const b = await one<{ business_type: string; name: string }>("SELECT business_type, name FROM business_profiles WHERE id = $1", [input.businessId]);
  const duration = Math.min(120, Math.max(10, Math.ceil(input.durationS + 1.5)));
  const prompt = composePrompt(input.mood, b.business_type);
  const id = newId("mus_");
  const count = await one<{ n: number }>("SELECT COUNT(*)::int AS n FROM music_tracks WHERE project_id = $1 AND source = 'generated'", [input.projectId]);
  const title = `${MOOD_LABEL[input.mood]} track ${Number(count.n) + 1} for this video`;
  await q(
    `INSERT INTO music_tracks (id, business_id, project_id, source, title, mood, status, prompt, apply_on_ready, duration_s)
     VALUES ($1,$2,$3,'generated',$4,$5,'generating',$6,$7,$8)`,
    [id, input.businessId, input.projectId, title, input.mood, prompt, Boolean(input.applyOnReady), duration],
  );
  try {
    const r = await pikaRequest("POST", "/v1/media/pika/pika-audio/pika-music", { prompt, duration, rewrite_prompt: false }, `music:${id}`);
    const state = String(getPath(r.json, "status") ?? "").toLowerCase();
    const reqId = getPath(r.json, "id");
    if (!r.ok || state === "failed" || !reqId) throw new Error(`Pika music (${r.status}): ${JSON.stringify(r.json).slice(0, 200)}`);
    await q("UPDATE music_tracks SET provider_request_id = $2, updated_at = now() WHERE id = $1", [id, String(reqId)]);
  } catch (e) {
    await q("UPDATE music_tracks SET status = 'failed', error = $2, updated_at = now() WHERE id = $1", [id, String(e).slice(0, 300)]);
  }
  await audit(input.actor ?? "music", "music.compose_started", "project", input.projectId, { track: id, mood: input.mood, duration });
  return one<TrackRow>("SELECT * FROM music_tracks WHERE id = $1", [id]);
}

/** Checks tracks being composed. Ready tracks are stored; a track meant for a finished video re-assembles it. */
export async function pollCompositions(now = new Date(), onApply?: (row: TrackRow) => Promise<void>): Promise<number> {
  const rows = await q<TrackRow>("SELECT * FROM music_tracks WHERE status = 'generating' ORDER BY created_at LIMIT 10");
  let n = 0;
  for (const row of rows) {
    if (now.getTime() - new Date(row.created_at).getTime() > COMPOSE_TIMEOUT_MS) {
      await q("UPDATE music_tracks SET status = 'failed', error = 'The music did not finish in time.', updated_at = now() WHERE id = $1 AND status = 'generating'", [row.id]);
      continue;
    }
    if (!row.provider_request_id || !composeAvailable()) continue;
    let r;
    try {
      r = await pikaRequest("GET", `/v1/media/jobs/${encodeURIComponent(row.provider_request_id)}`);
    } catch {
      continue;
    }
    if (!r.ok) continue;
    const state = String(getPath(r.json, "status") ?? "").toLowerCase();
    if (state === "failed" || state === "cancelled") {
      const why = getPath(r.json, "error.code") ?? getPath(r.json, "error.message") ?? state;
      await q("UPDATE music_tracks SET status = 'failed', error = $2, updated_at = now() WHERE id = $1", [row.id, `The music could not be made (${String(why).slice(0, 120)}).`]);
      n++;
      continue;
    }
    if (state !== "completed") continue;
    const url = getPath(r.json, "output.audio.url");
    try {
      if (!url) throw new Error("no audio URL");
      const res = await fetch(String(url), { headers: String(url).includes("api.dev.pika.art") ? { Authorization: `Bearer ${process.env.PIKA_API_KEY ?? ""}` } : {} });
      if (!res.ok) throw new Error(`download ${res.status}`);
      const stored = await putFile(`businesses/${row.business_id}/music/${row.id}.mp3`, Buffer.from(await res.arrayBuffer()));
      const pr = await probe(await localPath(stored)).catch(() => ({ durationS: null }));
      const seconds = pr.durationS ?? Number(row.duration_s ?? 30);
      const charge = Number(getPath(r.json, "billing.charge_micro_usd"));
      const cost = Number.isFinite(charge) && charge > 0 ? charge / 1_000_000 : Math.round((seconds / 60) * COMPOSE_USD_PER_MINUTE * 10000) / 10000;
      const claimed = await q("UPDATE music_tracks SET status = 'ready', storage_path = $2, duration_s = $3, cost_usd = $4, updated_at = now() WHERE id = $1 AND status = 'generating' RETURNING id", [row.id, stored, seconds, cost]);
      if (!claimed.length) continue;
      await audit("music", "music.compose_ready", "music_track", row.id, { seconds, cost });
      n++;
      if (row.apply_on_ready && row.project_id && onApply) await onApply({ ...row, status: "ready", storage_path: stored });
    } catch (e) {
      await q("UPDATE music_tracks SET status = 'failed', error = $2, updated_at = now() WHERE id = $1", [row.id, `The music could not be saved (${String(e).slice(0, 120)}).`]);
    }
  }
  return n;
}

/**
 * Called while a new video's scenes are being animated: starts composing its
 * music, so the track is usually ready when the clips are.
 */
export async function ensureVideoMusic(p: ProjectLike, planMood: string | null | undefined, durationS: number): Promise<void> {
  if (!composeAvailable()) return;
  const settings = await businessMusic(p.business_id);
  const c = projectChoice(p, settings, planMood);
  if (c.kind !== "pick" || !c.ai) return;
  const existing = await composedFor(p.id, c.mood);
  if (existing) return;
  // Only one try per video and mood: a failed composition falls back to the library.
  const failed = await maybe("SELECT 1 FROM music_tracks WHERE project_id = $1 AND mood = $2 AND status = 'failed'", [p.id, c.mood]);
  if (failed) return;
  await startComposition({ businessId: p.business_id, projectId: p.id, mood: c.mood, durationS });
}

/** True while this video's composed track is still being made and is worth waiting for. */
export async function waitingForMusic(p: ProjectLike, planMood: string | null | undefined, now = new Date()): Promise<boolean> {
  if (!composeAvailable()) return false;
  const settings = await businessMusic(p.business_id);
  const c = projectChoice(p, settings, planMood);
  if (c.kind !== "pick" || !c.ai) return false;
  const row = await composedFor(p.id, c.mood);
  return Boolean(row && row.status === "generating" && now.getTime() - new Date(row.created_at).getTime() < COMPOSE_WAIT_MS);
}

// ------------------------------------------------------------------ uploads

export const MAX_UPLOAD_BYTES = 40 * 1024 * 1024;
export const UPLOAD_CHUNK_BYTES = 3 * 1024 * 1024;
const MAX_TRACK_S = 180;

/** Stores one piece of an upload (pieces keep every request under the host's body limit). */
export async function putUploadChunk(businessId: string, uploadId: string, index: number, data: Buffer): Promise<void> {
  if (!/^[a-z0-9-]{8,64}$/i.test(uploadId) || !(index >= 0 && index < 20)) throw new UserError("That upload is not valid.");
  if (data.length > UPLOAD_CHUNK_BYTES + 1024) throw new UserError("That piece of the file is too large.");
  await putFile(`businesses/${businessId}/music-upload/${uploadId}/${index}`, data);
}

/** Joins the pieces, converts the audio to a standard MP3 (at most 3 minutes) and adds it to the owner's tracks. */
export async function finishUpload(input: { businessId: string; actor: string; uploadId: string; parts: number; title: string; rights: boolean; mood: Mood | null }): Promise<TrackRow> {
  if (!input.rights) throw new UserError("Confirm you have the right to use this music in your videos.");
  if (!/^[a-z0-9-]{8,64}$/i.test(input.uploadId) || !(input.parts >= 1 && input.parts <= 20)) throw new UserError("That upload is not valid.");
  const dir = tmpDir("rample-music-");
  const prefix = `businesses/${input.businessId}/music-upload/${input.uploadId}`;
  try {
    const raw = path.join(dir, "upload.bin");
    let total = 0;
    for (let i = 0; i < input.parts; i++) {
      const part = await readFile(`${prefix}/${i}`).catch(() => null);
      if (!part) throw new UserError("Part of the file did not arrive. Please try again.");
      total += part.length;
      if (total > MAX_UPLOAD_BYTES) throw new UserError("That file is too large (40 MB at most).");
      fs.appendFileSync(raw, part);
    }
    const out = path.join(dir, "track.mp3");
    try {
      await ffmpeg([...SAFE_INPUT, "-i", raw, "-vn", "-t", String(MAX_TRACK_S), "-ac", "2", "-ar", "44100", "-c:a", "libmp3lame", "-b:a", "160k", out]);
    } catch {
      throw new UserError("That file is not audio Rample can read. Try an MP3, M4A or WAV file.");
    }
    const pr = await probe(out);
    if (!pr.durationS || pr.durationS < 3) throw new UserError("That track is too short (at least 3 seconds).");
    const id = newId("mus_");
    const stored = await putFile(`businesses/${input.businessId}/music/${id}.mp3`, fs.readFileSync(out));
    const title = input.title.trim().slice(0, 80) || "My track";
    await q(
      `INSERT INTO music_tracks (id, business_id, source, title, mood, storage_path, duration_s, status, rights_confirmed)
       VALUES ($1,$2,'upload',$3,$4,$5,$6,'ready',true)`,
      [id, input.businessId, title, input.mood, stored, pr.durationS],
    );
    await audit(input.actor, "music.uploaded", "music_track", id, { title, seconds: pr.durationS });
    return one<TrackRow>("SELECT * FROM music_tracks WHERE id = $1", [id]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    for (let i = 0; i < input.parts; i++) await removeFile(`${prefix}/${i}`).catch(() => undefined);
  }
}

/** Removes an uploaded or composed track. Videos already made keep their sound; new ones fall back to the library. */
export async function deleteTrack(businessId: string, trackId: string, actor: string): Promise<void> {
  const row = await maybe<TrackRow>("SELECT * FROM music_tracks WHERE id = $1 AND business_id = $2 AND deleted_at IS NULL", [trackId, businessId]);
  if (!row) throw new UserError("That track was not found.");
  await q("UPDATE music_tracks SET deleted_at = now() WHERE id = $1", [trackId]);
  const s = await businessMusic(businessId);
  if (s.track_id === trackId) await q("UPDATE business_profiles SET music_settings = $2 WHERE id = $1", [businessId, json({ ...s, mode: "rample", track_id: null })]);
  await audit(actor, "music.deleted", "music_track", trackId);
}

export async function saveBusinessMusic(businessId: string, change: Partial<MusicSettings>, actor: string): Promise<MusicSettings> {
  const next = normalizeMusicSettings({ ...(await businessMusic(businessId)), ...change });
  if (next.track_id && !(await trackSource(businessId, next.track_id))) throw new UserError("That track was not found.");
  await q("UPDATE business_profiles SET music_settings = $2 WHERE id = $1", [businessId, json(next)]);
  await audit(actor, "music.settings_saved", "business", businessId, next as unknown as Record<string, unknown>);
  return next;
}
