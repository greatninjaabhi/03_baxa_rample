// ElevenLabs text-to-speech adapter (PRD v4 AM4-13). Only the voice service
// calls this file. Request shape per ElevenLabs' API docs (POST
// /v1/text-to-speech/{voice_id}/with-timestamps, xi-api-key header); verify
// model names and voice settings against the current docs before launch.
import { VOICE_STYLES, type VoiceSettings } from "./settings";

export class VoiceProviderError extends Error {
  constructor(message: string, public retryable = false) {
    super(message);
  }
}

const base = () => (process.env.ELEVENLABS_API_BASE ?? "https://api.elevenlabs.io").replace(/\/$/, "");
const key = () => process.env.ELEVENLABS_API_KEY ?? "";
export const elevenLabsConfigured = () => Boolean(process.env.ELEVENLABS_API_KEY);

const TIMEOUT_MS = () => Number(process.env.ELEVENLABS_TIMEOUT_MS ?? 30_000);
const RETRY_BASE_MS = () => Number(process.env.ELEVENLABS_RETRY_BASE_MS ?? 1_000);
const MAX_ATTEMPTS = 3;

// A small concurrency limit so parallel scenes cannot trip ElevenLabs' rate limits.
const MAX_CONCURRENT = Number(process.env.ELEVENLABS_CONCURRENCY ?? 2);
let active = 0;
const waiting: (() => void)[] = [];
async function withSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (active >= MAX_CONCURRENT) await new Promise<void>((res) => waiting.push(res));
  active++;
  try {
    return await fn();
  } finally {
    active--;
    waiting.shift()?.();
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Retries 429 and 5xx with exponential backoff (3 attempts), honoring Retry-After. */
async function request(path: string, init: RequestInit): Promise<Response> {
  let lastErr: VoiceProviderError | null = null;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    let res: Response;
    try {
      res = await fetch(`${base()}${path}`, { ...init, headers: { "xi-api-key": key(), ...(init.headers ?? {}) }, signal: AbortSignal.timeout(TIMEOUT_MS()) });
    } catch (e) {
      lastErr = new VoiceProviderError(`ElevenLabs request failed: ${String(e).slice(0, 200)}`, true);
      if (attempt < MAX_ATTEMPTS) await sleep(RETRY_BASE_MS() * 2 ** (attempt - 1));
      continue;
    }
    if (res.ok) return res;
    const body = (await res.text().catch(() => "")).slice(0, 300);
    const retryable = res.status === 429 || res.status >= 500;
    lastErr = new VoiceProviderError(`ElevenLabs returned ${res.status}${body ? `: ${body}` : ""}`, retryable);
    if (!retryable || attempt === MAX_ATTEMPTS) break;
    const ra = Number(res.headers.get("retry-after"));
    const wait = Number.isFinite(ra) && ra > 0 ? Math.min(10_000, ra * 1000) : RETRY_BASE_MS() * 2 ** (attempt - 1);
    await sleep(wait);
  }
  throw lastErr ?? new VoiceProviderError("ElevenLabs request failed");
}

/** Characters left on the account, or null when it cannot be read (the batch still runs). */
export async function remainingCharacters(): Promise<number | null> {
  try {
    const res = await request("/v1/user/subscription", { method: "GET" });
    const j = (await res.json()) as { character_count?: number; character_limit?: number };
    if (typeof j.character_count !== "number" || typeof j.character_limit !== "number") return null;
    return j.character_limit - j.character_count;
  } catch {
    return null;
  }
}

export interface ElevenLabsResult {
  audio: Buffer;
  words: { word: string; startMs: number; endMs: number }[] | null;
}

function wordsFromAlignment(a: { characters?: string[]; character_start_times_seconds?: number[]; character_end_times_seconds?: number[] } | undefined) {
  if (!a?.characters?.length || !a.character_start_times_seconds || !a.character_end_times_seconds) return null;
  const out: { word: string; startMs: number; endMs: number }[] = [];
  let cur = "";
  let start = 0;
  let end = 0;
  a.characters.forEach((ch, i) => {
    if (/\s/.test(ch)) {
      if (cur) out.push({ word: cur, startMs: Math.round(start * 1000), endMs: Math.round(end * 1000) });
      cur = "";
      return;
    }
    if (!cur) start = a.character_start_times_seconds![i];
    cur += ch;
    end = a.character_end_times_seconds![i];
  });
  if (cur) out.push({ word: cur, startMs: Math.round(start * 1000), endMs: Math.round(end * 1000) });
  return out;
}

export async function elevenLabsSpeak(text: string, v: VoiceSettings): Promise<ElevenLabsResult> {
  return withSlot(async () => {
    const timestamps = process.env.ELEVENLABS_TIMESTAMPS !== "false";
    const path = `/v1/text-to-speech/${encodeURIComponent(v.voice_id)}${timestamps ? "/with-timestamps" : ""}?output_format=mp3_44100_128`;
    const res = await request(path, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: timestamps ? "application/json" : "audio/mpeg" },
      body: JSON.stringify({
        text,
        model_id: v.model_id,
        voice_settings: { stability: v.stability, similarity_boost: v.similarity, style: VOICE_STYLES[v.style] ?? 0, speed: v.speed },
      }),
    });
    if (!timestamps) return { audio: Buffer.from(await res.arrayBuffer()), words: null };
    const j = (await res.json()) as { audio_base64?: string; alignment?: Parameters<typeof wordsFromAlignment>[0] };
    if (!j.audio_base64) throw new VoiceProviderError("ElevenLabs returned no audio");
    return { audio: Buffer.from(j.audio_base64, "base64"), words: wordsFromAlignment(j.alignment) };
  });
}
