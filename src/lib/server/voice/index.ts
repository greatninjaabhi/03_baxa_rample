// Voice service (PRD v4 AM4-6, AM4-13). The rest of the pipeline never
// touches ElevenLabs directly: it asks for a scene's voiceover here.
// - Cache key = hash of (text, voice id, model, speed, stability, similarity, style);
//   restyle, reassembly, retries and reused scenes never re-bill characters.
// - The line must fit its scene: one faster re-synthesis (up to 1.15x), then
//   the scene fails with a message to shorten the line. Never trim mid-word.
// - A failure is never silent: the scene and the video get voice_status "failed".
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { audit } from "../audit";
import { json, maybe, q } from "../db";
import { ffmpeg, ffmpegPath, probe, tmpDir } from "../media/ffmpeg";
import { localPath, putLocalFile } from "../storage";
import { recordVoiceUsage } from "../usage";
import { elevenLabsConfigured, elevenLabsSpeak, remainingCharacters, VoiceProviderError } from "./elevenlabs";
import { MAX_FIT_SPEED, type VoiceSettings } from "./settings";

export type VoiceStatus = "ok" | "none" | "builtin" | "failed";

export interface SynthResult {
  /** Storage path of the audio. */
  file: string;
  durationMs: number;
  characters: number;
  provider: "elevenlabs" | "builtin";
  words?: { word: string; startMs: number; endMs: number }[] | null;
}

export function voiceHash(text: string, v: VoiceSettings): string {
  return createHash("sha256").update(JSON.stringify([text.trim(), v.voice_id, v.model_id, v.speed, v.stability, v.similarity, v.style])).digest("hex").slice(0, 40);
}

let fliteOk: boolean | undefined;
/** The built-in voice is FFmpeg's flite filter; the static FFmpeg on Vercel does not have it. */
export function builtinAvailable(): boolean {
  if (process.env.VOICE_BUILTIN === "off") return false;
  if (fliteOk === undefined) {
    try {
      fliteOk = execFileSync(ffmpegPath(), ["-hide_banner", "-filters"], { encoding: "utf8", timeout: 10_000 }).includes(" flite ");
    } catch {
      fliteOk = false;
    }
  }
  return fliteOk;
}

async function durationMsOf(file: string): Promise<number> {
  const p = await probe(file);
  return Math.round((p.durationS ?? 0) * 1000);
}

async function builtinSpeak(text: string, outFile: string, tempo = 1): Promise<void> {
  if (!builtinAvailable()) throw new VoiceProviderError("the built-in voice is not available on this server");
  const tf = `${outFile}.txt`;
  fs.writeFileSync(tf, text);
  await ffmpeg(["-f", "lavfi", "-i", `flite=textfile=${tf}:voice=slt`, ...(tempo !== 1 ? ["-af", `atempo=${tempo}`] : []), "-ar", "44100", "-ac", "2", outFile]);
}

/** One synthesis call, fitted to the scene length. Throws on failure. */
export async function synthesize(input: { text: string; voice: VoiceSettings; businessId: string; sceneId: string; projectId?: string | null; maxDurationMs: number; provider: "elevenlabs" | "builtin" }): Promise<SynthResult> {
  const dir = tmpDir("rample-voice-");
  try {
    const hash = voiceHash(input.text, input.voice);
    if (input.provider === "elevenlabs") {
      let speed = input.voice.speed;
      for (let attempt = 0; attempt < 2; attempt++) {
        const r = await elevenLabsSpeak(input.text, { ...input.voice, speed });
        await recordVoiceUsage({ model: input.voice.model_id, characters: input.text.length, businessId: input.businessId, projectId: input.projectId });
        const f = path.join(dir, `vo-${attempt}.mp3`);
        fs.writeFileSync(f, r.audio);
        const ms = await durationMsOf(f);
        if (ms <= input.maxDurationMs || attempt === 1) {
          if (ms > input.maxDurationMs) throw new LineTooLong(ms, input.maxDurationMs);
          const stored = await putLocalFile(`businesses/${input.businessId}/voiceover/${hash}.mp3`, f);
          return { file: stored, durationMs: ms, characters: input.text.length, provider: "elevenlabs", words: r.words };
        }
        // Too long: re-synthesize once, slightly faster, within a bounded range.
        speed = Math.min(MAX_FIT_SPEED, Math.max(speed, (speed * ms) / input.maxDurationMs));
        if (speed <= input.voice.speed) throw new LineTooLong(ms, input.maxDurationMs);
      }
      throw new VoiceProviderError("unreachable");
    }
    const f = path.join(dir, "vo.wav");
    await builtinSpeak(input.text, f);
    let ms = await durationMsOf(f);
    if (ms > input.maxDurationMs) {
      const tempo = Math.min(MAX_FIT_SPEED, ms / input.maxDurationMs);
      await builtinSpeak(input.text, f, tempo);
      ms = await durationMsOf(f);
      if (ms > input.maxDurationMs) throw new LineTooLong(ms, input.maxDurationMs);
    }
    const stored = await putLocalFile(`businesses/${input.businessId}/voiceover/${hash}-builtin.wav`, f);
    return { file: stored, durationMs: ms, characters: input.text.length, provider: "builtin", words: null };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export class LineTooLong extends Error {
  constructor(public ms: number, public maxMs: number) {
    super(`the spoken line takes ${(ms / 1000).toFixed(1)}s but the scene is ${(maxMs / 1000).toFixed(1)}s; shorten the line`);
  }
}

export interface SceneVoiceInput {
  id: string;
  voiceover: string;
  duration_s: number;
  voiceover_hash: string | null;
  voiceover_path: string | null;
  voiceover_ms: number | null;
}

export interface SceneVoice {
  status: VoiceStatus;
  /** Local file for assembly (null when there is no speech). */
  localFile: string | null;
  error: string | null;
  cached: boolean;
}

async function saveScene(sceneId: string, v: { hash: string | null; path: string | null; ms: number | null; words: unknown; status: VoiceStatus; error: string | null }) {
  await q("UPDATE scenes SET voiceover_hash = $2, voiceover_path = $3, voiceover_ms = $4, voiceover_words = $5, voice_status = $6, voice_error = $7 WHERE id = $1", [
    sceneId, v.hash, v.path, v.ms, v.words ? json(v.words) : null, v.status, v.error,
  ]);
}

/**
 * The voiceover for one scene, from the cache when the hash matches (no HTTP
 * call), else synthesized. Reused scenes across versions reuse the cached audio.
 */
export async function ensureSceneVoice(scene: SceneVoiceInput, ctx: { businessId: string; projectId: string | null; voice: VoiceSettings }): Promise<SceneVoice> {
  const text = scene.voiceover.trim();
  if (!text) {
    await saveScene(scene.id, { hash: null, path: null, ms: null, words: null, status: "none", error: null });
    return { status: "none", localFile: null, error: null, cached: false };
  }
  const hash = voiceHash(text, ctx.voice);
  const maxMs = Math.round(Number(scene.duration_s) * 1000);
  // Cache: this scene, or any scene of this business with the same hash.
  const hit =
    scene.voiceover_hash === hash && scene.voiceover_path
      ? { voiceover_path: scene.voiceover_path, voiceover_ms: scene.voiceover_ms, voiceover_words: null as unknown, voice_status: null as string | null }
      : await maybe<{ voiceover_path: string; voiceover_ms: number | null; voiceover_words: unknown; voice_status: string | null }>(
          `SELECT s.voiceover_path, s.voiceover_ms, s.voiceover_words, s.voice_status FROM scenes s
           JOIN storyboard_versions v ON v.id = s.storyboard_version_id JOIN projects p ON p.id = v.project_id
           WHERE p.business_id = $1 AND s.voiceover_hash = $2 AND s.voiceover_path IS NOT NULL AND s.voice_status IN ('ok','builtin')
           ORDER BY v.created_at DESC LIMIT 1`,
          [ctx.businessId, hash],
        );
  if (hit && (hit.voiceover_ms ?? 0) <= maxMs) {
    const file = await localPath(hit.voiceover_path).catch(() => null);
    if (file) {
      const status: VoiceStatus = hit.voiceover_path.endsWith("-builtin.wav") ? "builtin" : "ok";
      if (scene.voiceover_hash !== hash || scene.voiceover_path !== hit.voiceover_path)
        await saveScene(scene.id, { hash, path: hit.voiceover_path, ms: hit.voiceover_ms, words: hit.voiceover_words, status, error: null });
      return { status, localFile: file, error: null, cached: true };
    }
  }
  const errors: string[] = [];
  const order: ("elevenlabs" | "builtin")[] = elevenLabsConfigured() ? ["elevenlabs", "builtin"] : ["builtin"];
  for (const provider of order) {
    try {
      const r = await synthesize({ text, voice: ctx.voice, businessId: ctx.businessId, sceneId: scene.id, projectId: ctx.projectId, maxDurationMs: maxMs, provider });
      const status: VoiceStatus = provider === "elevenlabs" ? "ok" : "builtin";
      const note = errors.length ? `ElevenLabs failed (${errors.join("; ")}); the built-in voice was used` : null;
      await saveScene(scene.id, { hash, path: r.file, ms: r.durationMs, words: r.words ?? null, status, error: note });
      return { status, localFile: await localPath(r.file), error: note, cached: false };
    } catch (e) {
      // A line that does not fit is a validation failure for that scene, not a provider problem.
      if (e instanceof LineTooLong) {
        errors.push(e.message);
        break;
      }
      errors.push(e instanceof Error ? e.message : String(e));
    }
  }
  const error = errors.join("; ").slice(0, 500) || "no voice provider is available";
  await saveScene(scene.id, { hash, path: null, ms: null, words: null, status: "failed", error });
  await audit("assembly", "voiceover.failed", "scene", scene.id, { error });
  return { status: "failed", localFile: null, error, cached: false };
}

/**
 * Reads the remaining ElevenLabs character quota before a batch. Below what
 * the video needs, it is treated as a provider failure (voice_status failed).
 */
export async function quotaProblem(texts: string[]): Promise<string | null> {
  if (!elevenLabsConfigured()) return null;
  const need = texts.reduce((n, t) => n + t.trim().length, 0);
  if (!need) return null;
  const left = await remainingCharacters();
  if (left !== null && left < need) return `the ElevenLabs character quota is too low (${left} left, ${need} needed)`;
  return null;
}

/** The video-level status from its scenes (AM4-6). */
export function videoVoiceStatus(scenes: VoiceStatus[]): VoiceStatus {
  if (scenes.includes("failed")) return "failed";
  if (scenes.every((s) => s === "none")) return "none";
  if (scenes.includes("builtin")) return "builtin";
  return "ok";
}

export interface VideoVoice {
  status: VoiceStatus;
  /** Storage path of the audio (for Shotstack). */
  storagePath: string | null;
  /** Local file for assembly (null when there is no speech). */
  localFile: string | null;
  error: string | null;
  durationMs: number | null;
  words: { word: string; startMs: number; endMs: number }[] | null;
  cached: boolean;
}

/**
 * Continuous voiceover: the whole script read in one take and laid across the
 * whole video, so there are no gaps or restarts between scenes. Cached by the
 * script and voice settings (video_voiceovers), so a restyle or a caption edit
 * never re-bills characters. It must fit the video (one faster take, then a
 * clear message to shorten the script).
 */
export async function ensureVideoVoice(input: { script: string; maxMs: number; businessId: string; projectId: string | null; voice: VoiceSettings }): Promise<VideoVoice> {
  const text = input.script.trim();
  if (!text) return { status: "none", storagePath: null, localFile: null, error: null, durationMs: null, words: null, cached: false };
  const hash = voiceHash(`video|${text}`, input.voice);
  const hit = await maybe<{ path: string; ms: number; words: VideoVoice["words"]; provider: string }>("SELECT path, ms, words, provider FROM video_voiceovers WHERE hash = $1 AND business_id = $2", [hash, input.businessId]);
  if (hit && hit.ms <= input.maxMs) {
    const file = await localPath(hit.path).catch(() => null);
    if (file) return { status: hit.provider === "builtin" ? "builtin" : "ok", storagePath: hit.path, localFile: file, error: null, durationMs: hit.ms, words: hit.words, cached: true };
  }
  const errors: string[] = [];
  const order: ("elevenlabs" | "builtin")[] = elevenLabsConfigured() ? ["elevenlabs", "builtin"] : ["builtin"];
  for (const provider of order) {
    try {
      const r = await synthesize({ text, voice: input.voice, businessId: input.businessId, sceneId: "video", projectId: input.projectId, maxDurationMs: input.maxMs, provider });
      await q(
        `INSERT INTO video_voiceovers (hash, business_id, path, ms, words, provider) VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (hash) DO UPDATE SET path = $3, ms = $4, words = $5, provider = $6, created_at = now()`,
        [hash, input.businessId, r.file, r.durationMs, r.words ? json(r.words) : null, provider],
      );
      const note = errors.length ? `ElevenLabs failed (${errors.join("; ")}); the built-in voice was used` : null;
      return { status: provider === "elevenlabs" ? "ok" : "builtin", storagePath: r.file, localFile: await localPath(r.file), error: note, durationMs: r.durationMs, words: r.words ?? null, cached: false };
    } catch (e) {
      if (e instanceof LineTooLong) {
        errors.push(`the voiceover takes ${(e.ms / 1000).toFixed(1)}s but there is room for ${(e.maxMs / 1000).toFixed(1)}s; shorten the script or make the video longer`);
        break;
      }
      errors.push(e instanceof Error ? e.message : String(e));
    }
  }
  const error = errors.join("; ").slice(0, 500) || "no voice provider is available";
  if (input.projectId) await audit("assembly", "voiceover.failed", "project", input.projectId, { error, mode: "continuous" });
  return { status: "failed", storagePath: null, localFile: null, error, durationMs: null, words: null, cached: false };
}
