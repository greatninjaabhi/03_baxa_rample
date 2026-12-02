// A short sample of each vetted voice (PRD v4 AM4-13), generated once and cached in storage.
import { currentUser } from "@/lib/server/auth";
import { readFile, putFile } from "@/lib/server/storage";
import { elevenLabsConfigured, elevenLabsSpeak } from "@/lib/server/voice/elevenlabs";
import { normalizeVoice, VETTED_VOICES, VOICE_STYLES, VOICE_STYLE_STABILITY, type VoiceStyle } from "@/lib/server/voice/settings";
import { recordVoiceUsage } from "@/lib/server/usage";

export const maxDuration = 60;

const SAMPLE = "Hi there! This is how your videos will sound. Come see us soon.";

export async function GET(req: Request) {
  if (!(await currentUser())) return new Response("Sign in first", { status: 401 });
  const params = new URL(req.url).searchParams;
  const id = params.get("voice") ?? "";
  if (!VETTED_VOICES.some((v) => v.id === id)) return new Response("Unknown voice", { status: 404 });
  const styleParam = params.get("style") ?? "natural";
  if (!(styleParam in VOICE_STYLES)) return new Response("Unknown mood", { status: 404 });
  const style = styleParam as VoiceStyle;
  // Each voice and mood is generated once, then served from storage.
  const path = style === "natural" ? `voice-samples/${id}.mp3` : `voice-samples/${id}-${style}.mp3`;
  const cached = await readFile(path).catch(() => null);
  if (cached) return new Response(new Uint8Array(cached), { headers: { "Content-Type": "audio/mpeg", "Cache-Control": "private, max-age=86400" } });
  if (!elevenLabsConfigured()) return new Response("ElevenLabs is not configured", { status: 404 });
  try {
    const voice = normalizeVoice({ voice_id: id, style, stability: VOICE_STYLE_STABILITY[style] });
    const r = await elevenLabsSpeak(SAMPLE, voice);
    await recordVoiceUsage({ model: voice.model_id, characters: SAMPLE.length });
    await putFile(path, r.audio);
    return new Response(new Uint8Array(r.audio), { headers: { "Content-Type": "audio/mpeg", "Cache-Control": "private, max-age=86400" } });
  } catch (e) {
    return new Response(`Could not make a sample: ${String(e).slice(0, 200)}`, { status: 502 });
  }
}
