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

/**
 * The mood of the voice: a curated list mapped to ElevenLabs' style setting (how
 * much expression) and stability (lower = more lively, higher = steadier).
 */
export const VOICE_STYLES = { natural: 0, calm: 0.1, warm: 0.2, friendly: 0.3, energetic: 0.45, excited: 0.65, professional: 0.05, soothing: 0.15 } as const;
export type VoiceStyle = keyof typeof VOICE_STYLES;
export const VOICE_STYLE_STABILITY: Record<VoiceStyle, number> = { natural: 0.5, calm: 0.7, warm: 0.55, friendly: 0.45, energetic: 0.35, excited: 0.25, professional: 0.8, soothing: 0.85 };
export const VOICE_STYLE_LABEL: Record<VoiceStyle, { label: string; hint: string }> = {
  natural: { label: "Natural", hint: "Plain and clear" },
  friendly: { label: "Friendly", hint: "Smiling and easy" },
  warm: { label: "Warm", hint: "Kind and welcoming" },
  calm: { label: "Calm", hint: "Relaxed and steady" },
  soothing: { label: "Soothing", hint: "Soft and gentle" },
  professional: { label: "Professional", hint: "Polished and sure" },
  energetic: { label: "Energetic", hint: "Upbeat and lively" },
  excited: { label: "Excited", hint: "Big energy, hype" },
};
export const VOICE_STYLE_ORDER: VoiceStyle[] = ["natural", "friendly", "warm", "calm", "soothing", "professional", "energetic", "excited"];
export const VOICE_SPEEDS = [
  { value: 0.9, label: "Slower" },
  { value: 1, label: "Normal" },
  { value: 1.1, label: "Faster" },
] as const;

/** One video's voice: any field left null follows the business voice. */
export interface VideoVoiceChoice {
  voice_id: string | null;
  style: VoiceStyle | null;
  speed: number | null;
}

export function normalizeVideoVoice(raw: unknown): VideoVoiceChoice | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const voice_id = typeof r.voice_id === "string" && VETTED_VOICES.some((v) => v.id === currentVoiceId(r.voice_id as string)) ? currentVoiceId(r.voice_id as string) : null;
  const style = (Object.keys(VOICE_STYLES) as VoiceStyle[]).includes(r.style as VoiceStyle) ? (r.style as VoiceStyle) : null;
  const n = Number(r.speed);
  const speed = r.speed !== null && r.speed !== undefined && r.speed !== "" && Number.isFinite(n) ? Math.min(1.15, Math.max(0.85, n)) : null;
  if (!voice_id && !style && speed === null) return null;
  return { voice_id, style, speed };
}

/** The voice one video uses: its own choice over the business voice. */
export function voiceFor(projectVoice: unknown, businessVoice: unknown): VoiceSettings {
  const base = normalizeVoice(businessVoice);
  const v = normalizeVideoVoice(projectVoice);
  if (!v) return base;
  const style = v.style ?? base.style;
  return { ...base, voice_id: v.voice_id ?? base.voice_id, style, speed: v.speed ?? base.speed, stability: v.style ? VOICE_STYLE_STABILITY[style] : base.stability };
}

export const voiceName = (id: string) => VETTED_VOICES.find((v) => v.id === currentVoiceId(id))?.name ?? "Custom voice";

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
