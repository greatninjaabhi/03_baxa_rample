// Deterministic assembly (FR-23, FR-24): AI clips, voiceover, music,
// captions, overlays, and logo in 9:16 at 1080x1920. Text, prices, and logos
// are added only here, never by a video model. Shotstack is used when a key is
// configured; otherwise the built-in FFmpeg assembler runs (also in mock mode).
import fs from "node:fs";
import path from "node:path";
import { config } from "../config";
import { ffmpeg, tmpDir } from "./ffmpeg";

export interface AssemblyScene {
  order: number;
  durationS: number;
  treatment: "animate" | "end_card";
  /** Local file: the AI-rendered clip. Every scene has one; there is no still-photo fallback. */
  clipFile: string | null;
  photoFile: string;
  onScreenText: string;
  voiceover: string;
  voiceoverFile: string | null;
}

export interface AssemblyInput {
  scenes: AssemblyScene[];
  logoFile: string | null;
  musicMood: string;
  brandColor: string | null;
  outFile: string;
}

const FPS = 30;

export function wrapText(text: string, maxChars: number): string {
  const words = text.replace(/\s+/g, " ").trim().split(" ");
  const lines: string[] = [];
  let line = "";
  for (const w of words) {
    if (!line) line = w;
    else if ((line + " " + w).length <= maxChars) line += " " + w;
    else {
      lines.push(line);
      line = w;
    }
  }
  if (line) lines.push(line);
  return lines.join("\n");
}

function textFilters(dir: string, scene: AssemblyScene, endCard: boolean): string[] {
  const filters: string[] = [];
  const font = config.fontPath;
  if (scene.onScreenText.trim()) {
    const f = path.join(dir, `ost${scene.order}.txt`);
    fs.writeFileSync(f, wrapText(scene.onScreenText, endCard ? 18 : 22));
    filters.push(
      `drawtext=fontfile=${font}:textfile=${f}:expansion=none:fontsize=${endCard ? 84 : 68}:fontcolor=white:line_spacing=14:box=1:boxcolor=black@0.5:boxborderw=28:x=(w-text_w)/2:y=${endCard ? "h*0.52" : "h*0.16"}`,
    );
  }
  if (scene.voiceover.trim()) {
    const f = path.join(dir, `cap${scene.order}.txt`);
    fs.writeFileSync(f, wrapText(scene.voiceover, 30));
    filters.push(`drawtext=fontfile=${font}:textfile=${f}:expansion=none:fontsize=46:fontcolor=white:line_spacing=10:box=1:boxcolor=black@0.55:boxborderw=18:x=(w-text_w)/2:y=h*0.80`);
  }
  return filters;
}

async function renderSegment(dir: string, scene: AssemblyScene, logoFile: string | null): Promise<string> {
  if (!scene.clipFile) throw new Error(`Scene ${scene.order} has no rendered clip; every scene must be an AI-animated clip.`);
  const out = path.join(dir, `seg${scene.order}.mp4`);
  const frames = Math.round(scene.durationS * FPS);
  const enc = ["-frames:v", String(frames), "-r", String(FPS), "-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-pix_fmt", "yuv420p", "-an", out];
  const fit = "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,setsar=1";
  // The clip plays at its own speed, trimmed to the scene (held on its last frame if it is shorter).
  const clip = [fit, `fps=${FPS}`, `tpad=stop_mode=clone:stop_duration=${scene.durationS}`, `trim=duration=${scene.durationS}`, "setpts=PTS-STARTPTS"];
  if (scene.treatment === "end_card") {
    // Closing call to action: the animated clip, darkened, with the logo and large text on top.
    const text = textFilters(dir, scene, true);
    const inputs = ["-i", scene.clipFile];
    let graph = `[0:v]${clip.join(",")},eq=brightness=-0.22[bg]`;
    if (logoFile) {
      inputs.push("-loop", "1", "-framerate", String(FPS), "-t", String(scene.durationS), "-i", logoFile);
      graph += `;[1:v]scale=420:420:force_original_aspect_ratio=decrease[lg];[bg][lg]overlay=(W-w)/2:H*0.22[bg2]`;
    } else graph += `;[bg]null[bg2]`;
    graph += `;[bg2]${[...text, "format=yuv420p"].join(",")}[v]`;
    await ffmpeg([...inputs, "-filter_complex", graph, "-map", "[v]", ...enc]);
    return out;
  }
  const vf = [...clip, ...textFilters(dir, scene, false), "format=yuv420p"].join(",");
  await ffmpeg(["-i", scene.clipFile, "-vf", vf, ...enc]);
  return out;
}

/** Voiceover via ElevenLabs when a key is configured, else FFmpeg's built-in flite voice. */
export async function synthesizeVoiceover(text: string, outFile: string): Promise<void> {
  const key = process.env.ELEVENLABS_API_KEY;
  if (key) {
    const voice = process.env.ELEVENLABS_VOICE_ID ?? "21m00Tcm4TlvDq8ikWAM";
    const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voice}`, {
      method: "POST",
      headers: { "xi-api-key": key, "Content-Type": "application/json", Accept: "audio/mpeg" },
      body: JSON.stringify({ text, model_id: process.env.ELEVENLABS_MODEL_ID ?? "eleven_multilingual_v2" }),
    });
    if (!res.ok) throw new Error(`ElevenLabs failed: ${res.status}`);
    const mp3 = outFile.replace(/\.[a-z0-9]+$/i, ".mp3");
    fs.writeFileSync(mp3, Buffer.from(await res.arrayBuffer()));
    await ffmpeg(["-i", mp3, "-ar", "44100", "-ac", "2", outFile]);
    return;
  }
  const dir = path.dirname(outFile);
  const tf = path.join(dir, `${path.basename(outFile)}.txt`);
  fs.writeFileSync(tf, text);
  try {
    await ffmpeg(["-f", "lavfi", "-i", `flite=textfile=${tf}:voice=slt`, "-ar", "44100", "-ac", "2", outFile]);
  } catch (e) {
    // The static FFmpeg used on Vercel has no flite voice. Keep the video building with a
    // silent voice track (music still plays); set ELEVENLABS_API_KEY for a real voiceover.
    console.warn("[voiceover] built-in voice unavailable; using a silent track. Set ELEVENLABS_API_KEY for voiceover.", String(e).slice(0, 200));
    const seconds = Math.max(2, Math.round((text.split(/\s+/).filter(Boolean).length / 2.6) * 10) / 10);
    await ffmpeg(["-f", "lavfi", "-t", String(seconds), "-i", "anullsrc=r=44100:cl=stereo", outFile]);
  }
}

function musicSource(mood: string, total: number): string[] {
  const tracks = (process.env.MUSIC_TRACKS ?? process.env.MUSIC_URL ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (tracks.length) {
    let h = 0;
    for (const c of mood) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    return ["-stream_loop", "-1", "-i", tracks[h % tracks.length]];
  }
  // License-free generated pad so every video has a music bed.
  const expr = "0.05*sin(2*PI*220*t)*(0.6+0.4*sin(2*PI*0.25*t))+0.035*sin(2*PI*277.18*t)+0.035*sin(2*PI*329.63*t)";
  return ["-f", "lavfi", "-t", String(total), "-i", `aevalsrc='${expr}':s=44100:c=stereo`];
}

export async function assembleWithFfmpeg(input: AssemblyInput): Promise<void> {
  const dir = tmpDir("rample-asm-");
  try {
    const segs: string[] = [];
    for (const s of [...input.scenes].sort((a, b) => a.order - b.order)) segs.push(await renderSegment(dir, s, input.logoFile));
    const list = path.join(dir, "list.txt");
    fs.writeFileSync(list, segs.map((s) => `file '${s}'`).join("\n"));
    const video = path.join(dir, "video.mp4");
    await ffmpeg(["-f", "concat", "-safe", "0", "-i", list, "-c", "copy", video]);
    const total = input.scenes.reduce((s, x) => s + x.durationS, 0);

    const args = ["-i", video, ...musicSource(input.musicMood, total)];
    const filters = [`[1:a]volume=0.6,afade=t=in:d=0.5,afade=t=out:st=${Math.max(0, total - 1)}:d=1,atrim=duration=${total}[m]`];
    const mixInputs = ["[m]"];
    let start = 0;
    let idx = 2;
    for (const s of [...input.scenes].sort((a, b) => a.order - b.order)) {
      if (s.voiceoverFile) {
        args.push("-i", s.voiceoverFile);
        const ms = Math.round(start * 1000);
        filters.push(`[${idx}:a]atrim=duration=${s.durationS},adelay=${ms}|${ms},volume=1.6[v${idx}]`);
        mixInputs.push(`[v${idx}]`);
        idx++;
      }
      start += s.durationS;
    }
    // Sum music and voice at full level. amerge + pan does this on every FFmpeg version
    // (amix's normalize option needs FFmpeg 4.4+, and the static build used on Vercel is older).
    const n = mixInputs.length;
    const padded = mixInputs.map((label, i) => {
      filters.push(`${label}aformat=sample_rates=44100:channel_layouts=stereo,apad[p${i}]`);
      return `[p${i}]`;
    });
    if (n === 1) {
      filters.push(`${padded[0]}atrim=duration=${total}[a]`);
    } else {
      const left = Array.from({ length: n }, (_, i) => `c${i * 2}`).join("+");
      const right = Array.from({ length: n }, (_, i) => `c${i * 2 + 1}`).join("+");
      filters.push(`${padded.join("")}amerge=inputs=${n},pan=stereo|c0=${left}|c1=${right},atrim=duration=${total}[a]`);
    }
    await ffmpeg([...args, "-filter_complex", filters.join(";"), "-map", "0:v", "-map", "[a]", "-c:v", "copy", "-c:a", "aac", "-b:a", "160k", "-t", String(total), "-movflags", "+faststart", input.outFile]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Shotstack assembly (when SHOTSTACK_API_KEY is set). Assets are passed as short-lived public URLs. */
export async function assembleWithShotstack(input: {
  scenes: (AssemblyScene & { clipUrl: string | null; photoUrl: string; voiceoverUrl: string | null })[];
  logoUrl: string | null;
  musicUrl: string | null;
}): Promise<{ renderId: string }> {
  const key = process.env.SHOTSTACK_API_KEY!;
  const base = process.env.SHOTSTACK_API_BASE ?? "https://api.shotstack.io/edit/v1";
  let start = 0;
  const media: object[] = [];
  const text: object[] = [];
  const voice: object[] = [];
  for (const s of [...input.scenes].sort((a, b) => a.order - b.order)) {
    if (!s.clipUrl) throw new Error(`Scene ${s.order} has no rendered clip; every scene must be an AI-animated clip.`);
    media.push({ asset: { type: "video", src: s.clipUrl, volume: 0 }, start, length: s.durationS, fit: "cover", ...(s.treatment === "end_card" ? { filter: "darken" } : {}) });
    if (s.onScreenText) text.push({ asset: { type: "text", text: s.onScreenText, font: { size: s.treatment === "end_card" ? 80 : 64, color: "#ffffff" }, background: { color: "#000000", opacity: 0.5, padding: 24 } }, start, length: s.durationS, position: s.treatment === "end_card" ? "center" : "top", offset: { y: s.treatment === "end_card" ? 0 : -0.1 } });
    if (s.voiceover) text.push({ asset: { type: "text", text: s.voiceover, font: { size: 44, color: "#ffffff" }, background: { color: "#000000", opacity: 0.55, padding: 16 } }, start, length: s.durationS, position: "bottom", offset: { y: 0.1 } });
    if (s.voiceoverUrl) voice.push({ asset: { type: "audio", src: s.voiceoverUrl }, start, length: s.durationS });
    start += s.durationS;
  }
  const tracks: object[] = [{ clips: text }];
  if (input.logoUrl) {
    const last = input.scenes[input.scenes.length - 1];
    if (last?.treatment === "end_card") tracks.push({ clips: [{ asset: { type: "image", src: input.logoUrl }, start: start - last.durationS, length: last.durationS, position: "center", offset: { y: 0.25 }, scale: 0.35 }] });
  }
  tracks.push({ clips: voice }, { clips: media });
  const body = {
    timeline: { ...(input.musicUrl ? { soundtrack: { src: input.musicUrl, effect: "fadeInFadeOut", volume: 0.5 } } : {}), tracks: tracks.filter((t: any) => t.clips.length) },
    output: { format: "mp4", size: { width: 1080, height: 1920 }, fps: FPS },
  };
  const res = await fetch(`${base}/render`, { method: "POST", headers: { "x-api-key": key, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`Shotstack render failed: ${res.status} ${await res.text()}`);
  const j = (await res.json()) as { response?: { id?: string } };
  if (!j.response?.id) throw new Error("Shotstack returned no render id");
  return { renderId: j.response.id };
}

export async function shotstackStatus(renderId: string): Promise<{ status: "pending" | "done" | "failed"; url?: string; error?: string }> {
  const base = process.env.SHOTSTACK_API_BASE ?? "https://api.shotstack.io/edit/v1";
  const res = await fetch(`${base}/render/${renderId}`, { headers: { "x-api-key": process.env.SHOTSTACK_API_KEY! } });
  if (!res.ok) return { status: "failed", error: `status ${res.status}` };
  const j = (await res.json()) as { response?: { status?: string; url?: string; error?: string } };
  const st = j.response?.status;
  if (st === "done") return { status: "done", url: j.response?.url };
  if (st === "failed") return { status: "failed", error: j.response?.error ?? "render failed" };
  return { status: "pending" };
}
