// Per-business voice settings (PRD v4 AM4-13). Env values are the defaults.
import { VOICE_MODES, type VoiceMode } from "../../core/text-plan";

export interface VoiceSettings {
  /** One continuous voiceover across the whole video (default), or a separate line per scene. */
  mode: VoiceMode;
  voice_id: string;
  model_id: string;
  speed: number;
  stability: number;
  similarity: number;
  style: VoiceStyle;
}

/** A short curated list of styles the team approves, mapped to ElevenLabs' style setting. */
export const VOICE_STYLES = { natural: 0, calm: 0.1, warm: 0.2, energetic: 0.45 } as const;
export type VoiceStyle = keyof typeof VOICE_STYLES;

/**
 * Vetted voices offered to owners (Q13). These are ElevenLabs premade voice ids;
 * confirm each is still in the account's voice library before launch.
 */
export const VETTED_VOICES: { id: string; name: string; description: string }[] = [
  { id: "Xb7hH8MSUJpSbSDYk0k2", name: "Alice", description: "Calm, clear female voice" },
  { id: "EXAVITQu4vr4xnSDxMaL", name: "Sarah", description: "Soft, friendly female voice" },
  { id: "pNInz6obpgDQGcFmaJgB", name: "Adam", description: "Deep, confident male voice" },
  { id: "ErXwobaYiN019PkySvjV", name: "Antoni", description: "Warm, well-rounded male voice" },
  { id: "TX3LPaxmHKxFdv7VOQHJ", name: "Liam", description: "Young, upbeat male voice" },
];

/**
 * Rachel and Josh are ElevenLabs "library" voices, which free plans cannot use through the API
 * (402 paid_plan_required). They were replaced by Alice and Liam; saved settings and the env default
 * that still hold the old ids are mapped to the replacements so videos keep their voiceover.
 */
const RETIRED_VOICES: Record<string, string> = {
  "21m00Tcm4TlvDq8ikWAM": "Xb7hH8MSUJpSbSDYk0k2", // Rachel -> Alice
  "TxGEqnHWrfWFTfGW9XjX": "TX3LPaxmHKxFdv7VOQHJ", // Josh -> Liam
};
const currentVoiceId = (id: string) => RETIRED_VOICES[id] ?? id;

const clamp = (v: unknown, lo: number, hi: number, d: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
};

/** The voiceover mode for one video: its own choice, else the business default (continuous). */
export function effectiveVoiceMode(projectMode: VoiceMode | null | undefined, businessVoice: unknown): VoiceMode {
  return projectMode ?? normalizeVoice(businessVoice).mode;
}

export function defaultVoiceId(): string {
  return currentVoiceId(process.env.ELEVENLABS_VOICE_ID || VETTED_VOICES[0].id);
}

export function normalizeVoice(raw: unknown): VoiceSettings {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const style = (Object.keys(VOICE_STYLES) as VoiceStyle[]).includes(r.style as VoiceStyle) ? (r.style as VoiceStyle) : "natural";
  return {
    mode: VOICE_MODES.includes(r.mode as VoiceMode) ? (r.mode as VoiceMode) : "continuous",
    voice_id: typeof r.voice_id === "string" && /^[A-Za-z0-9]{8,40}$/.test(r.voice_id) ? currentVoiceId(r.voice_id) : defaultVoiceId(),
    model_id: process.env.ELEVENLABS_MODEL_ID || "eleven_multilingual_v2",
    speed: clamp(r.speed, 0.85, 1.15, 1),
    stability: clamp(r.stability, 0, 1, 0.5),
    similarity: clamp(r.similarity, 0, 1, 0.75),
    style,
  };
}

/** The highest speed the fit step may use when a line runs long (proposal). */
export const MAX_FIT_SPEED = 1.15;
