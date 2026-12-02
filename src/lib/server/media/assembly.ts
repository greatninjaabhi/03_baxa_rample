// Deterministic assembly (FR-23, FR-24): AI clips, voiceover, music,
// captions, overlays, and logo in 9:16 at 1080x1920. Text, prices, and logos
// are added only here, never by a video model. Shotstack is used when a key is
// configured; otherwise the built-in FFmpeg assembler runs (also in mock mode).
import { musicFilter, VOLUME_GAIN, type MusicMix } from "../../core/music";
import fs from "node:fs";
import path from "node:path";
import { FONT_FAMILY, fontFile, FRAME, type Animation, type FontId, type TextBox, type TextRole } from "../../core/caption-style";
import { compileBlock, POP_S, SLIDE_S, type TextPiece } from "../../core/caption-anim";
import { config } from "../config";
import { ffmpeg, tmpDir } from "./ffmpeg";

/** One block of text, positioned by caption-style.ts. */
export interface DrawText {
  lines: string[];
  box: TextBox;
  startS: number;
  endS: number;
  /** Subtitles, headlines or the end card (decides which animations apply); default headline. */
  role?: TextRole;
  animation?: Animation;
}

/** Every drawable piece of the text layer, after animations are compiled. */
export function textPieces(overlays: Overlay[]): TextPiece[] {
  return overlays.flatMap((t) => compileBlock({ lines: t.lines, box: t.box, startS: t.startS, endS: t.endS, role: t.role ?? "overlay" }, t.animation ?? "none"));
}

/** The font file FFmpeg draws with. */
export function fontPathFor(font: FontId): string {
  return font === "classic" ? config.fontPath : path.join(process.cwd(), "assets", "fonts", fontFile(font));
}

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

/** Text drawn over the finished video, on video time (seconds from the start). */
export type Overlay = DrawText;

export interface AssemblyInput {
  scenes: AssemblyScene[];
  logoFile: string | null;
  /** Legacy: pick a MUSIC_TRACKS entry by mood. Used only when `music` is not given. */
  musicMood?: string;
  /** The music bed: a file (or URL) and how it is mixed. null file means no music. */
  music?: { file: string | null; mix: MusicMix } | null;
  outFile: string;
  /** Captions and details: a layer on top of the animated clips, never part of them. */
  overlays: Overlay[];
  /** Continuous voiceover: one file across the whole video (scene voiceoverFile is then unused). */
  voiceTrack?: { file: string; startS: number } | null;
}

const FPS = 30;

export { wrapText } from "../../core/caption-style";

const ffColor = (hex: string, alpha = 1) => `0x${hex.replace("#", "")}@${Math.round(alpha * 100) / 100}`;

const num = (x: number) => String(Math.round(x * 1000) / 1000);
/** An expression for a filter option: quoted, with commas escaped for the filtergraph. */
const expr = (e: string) => `'${e.replace(/,/g, "\\,")}'`;

/** The pop size factor over time, the same curve as popScale() in caption-anim.ts. */
function popExpr(a: number): string {
  const p1 = POP_S * 0.6;
  const u = `(t-${num(a)})`;
  return `if(lt(${u},${num(p1)}),0.7+0.38*${u}/${num(p1)},if(lt(${u},${num(POP_S)}),1.08-0.08*(${u}-${num(p1)})/${num(POP_S - p1)},1))`;
}

/** One drawtext filter per piece of text, from the shared caption pieces (caption-anim.ts), on video time. */
function overlayFilters(dir: string, overlays: Overlay[], totalS: number): string[] {
  return textPieces(overlays).map((p, i) => {
    const f = path.join(dir, `txt${i}.txt`);
    fs.writeFileSync(f, p.lines.join("\n"));
    const a = p.startS;
    const whole = a <= 0 && p.endS >= totalS;
    const pop = p.fx.popCenterY != null ? popExpr(a) : null;
    const size = pop ? expr(`${p.fontSize}*${pop}`) : String(p.fontSize);
    const x = p.left != null ? String(p.left) : expr(`${p.areaX}+(${p.areaW}-text_w)/2`);
    let y = String(p.y);
    if (pop && p.lines.length > 1) y = expr(`${num(p.fx.popCenterY!)}-text_h/2`);
    else if (pop) {
      const c = p.y + p.fontSize / 2;
      y = expr(`${num(p.fx.popCenterY!)}+(${num(c - p.fx.popCenterY!)})*(${pop})-${p.fontSize}*(${pop})/2`);
    } else if (p.fx.slide) y = expr(`${p.y}+${p.fx.slide}*pow(1-min(1,max(0,(t-${num(a)})/${SLIDE_S})),2)`);
    const fades: string[] = [];
    if (p.fx.fadeIn > 0) fades.push(`(t-${num(a)})/${num(p.fx.fadeIn)}`);
    if (p.fx.fadeOut > 0) fades.push(`(${num(p.endS)}-t)/${num(p.fx.fadeOut)}`);
    const alpha = fades.length ? expr(`max(0,min(1,${fades.length === 2 ? `min(${fades[0]},${fades[1]})` : fades[0]}))`) : null;
    return [
      `drawtext=fontfile=${fontPathFor(p.font)}:textfile=${f}:expansion=none:fontsize=${size}:fontcolor=${ffColor(p.color, p.textOpacity)}`,
      ...(p.lines.length > 1 ? [`line_spacing=${p.lineSpacing}`] : []),
      ...(p.box ? [`box=1:boxcolor=${ffColor(p.box.color, p.box.opacity)}:boxborderw=${p.box.border}`] : []),
      ...(p.outline ? [`borderw=${p.outline.width}:bordercolor=${ffColor(p.outline.color)}`] : []),
      ...(p.shadow ? [`shadowx=${p.shadow.offset}:shadowy=${p.shadow.offset}:shadowcolor=${ffColor(p.shadow.color, p.shadow.opacity)}`] : []),
      `x=${x}:y=${y}`,
      ...(alpha ? [`alpha=${alpha}`] : []),
      ...(whole ? [] : [`enable='between(t\\,${num(Math.max(0, a))}\\,${num(p.endS)})'`]),
    ].join(":");
  });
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
    const inputs = ["-i", scene.clipFile];
    let graph = `[0:v]${clip.join(",")},eq=brightness=-0.22[bg]`;
    if (logoFile) {
      inputs.push("-loop", "1", "-framerate", String(FPS), "-t", String(scene.durationS), "-i", logoFile);
      graph += `;[1:v]scale=420:420:force_original_aspect_ratio=decrease[lg];[bg][lg]overlay=(W-w)/2:H*0.2[bg2]`;
    } else graph += `;[bg]null[bg2]`;
    graph += `;[bg2]format=yuv420p[v]`;
    await ffmpeg([...inputs, "-filter_complex", graph, "-map", "[v]", ...enc]);
    return out;
  }
  const vf = [...clip, "format=yuv420p"].join(",");
  await ffmpeg(["-i", scene.clipFile, "-vf", vf, ...enc]);
  return out;
}

function musicSource(input: AssemblyInput, total: number): string[] {
  if (input.music !== undefined) {
    if (input.music?.file) return ["-stream_loop", "-1", "-i", input.music.file];
    return ["-f", "lavfi", "-t", String(total), "-i", "anullsrc=r=44100:cl=stereo"];
  }
  const mood = input.musicMood ?? "";
  const tracks = (process.env.MUSIC_TRACKS ?? process.env.MUSIC_URL ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (tracks.length) {
    let h = 0;
    for (const c of mood) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    return ["-stream_loop", "-1", "-i", tracks[h % tracks.length]];
  }
  // No licensed tracks configured: a silent bed, so a video with no voiceover is truly
  // silent (it still carries an audio track, which the technical check and Instagram expect).
  return ["-f", "lavfi", "-t", String(total), "-i", "anullsrc=r=44100:cl=stereo"];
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

    const args = ["-i", video, ...musicSource(input, total)];
    const mix: MusicMix = input.music?.mix ?? { volume: "medium", fade_in: true, fade_out: true, duck: true };
    // Captions and details are drawn here, once, over the whole video: they sit on top of the
    // animated clips (which never contain them), so text and voice edits never re-animate a scene.
    const drawn = overlayFilters(dir, input.overlays, total);
    // AM4-13 audio mix: each voiceover clip is normalized to a target loudness, and the
    // music is ducked under speech, instead of fixed gains. Voice lines fit their scene
    // (the voice service checks it), so nothing is trimmed mid-word.
    const filters = [`[1:a]${musicFilter(mix, total)}[m]`];
    const voiceLabels: string[] = [];
    let start = 0;
    let idx = 2;
    if (input.voiceTrack) {
      // Continuous voiceover: one take across the whole video, so there are no gaps between scenes.
      args.push("-i", input.voiceTrack.file);
      const ms = Math.round(input.voiceTrack.startS * 1000);
      filters.push(`[${idx}:a]loudnorm=I=-16:TP=-1.5:LRA=11,aresample=44100,aformat=sample_rates=44100:channel_layouts=stereo,adelay=${ms}|${ms},apad[v${idx}]`);
      voiceLabels.push(`[v${idx}]`);
      idx++;
    }
    for (const s of input.voiceTrack ? [] : [...input.scenes].sort((a, b) => a.order - b.order)) {
      if (s.voiceoverFile) {
        args.push("-i", s.voiceoverFile);
        const ms = Math.round(start * 1000);
        filters.push(`[${idx}:a]loudnorm=I=-16:TP=-1.5:LRA=11,aresample=44100,aformat=sample_rates=44100:channel_layouts=stereo,adelay=${ms}|${ms},apad[v${idx}]`);
        voiceLabels.push(`[v${idx}]`);
        idx++;
      }
      start += s.durationS;
    }
    if (!voiceLabels.length) {
      filters.push(`[m]apad,atrim=duration=${total}[a]`);
    } else {
      // Sum the voice clips (amerge + pan works on every FFmpeg version; amix's normalize needs 4.4+).
      const n = voiceLabels.length;
      if (n === 1) filters.push(`${voiceLabels[0]}atrim=duration=${total}[vb]`);
      else {
        const left = Array.from({ length: n }, (_, i) => `c${i * 2}`).join("+");
        const right = Array.from({ length: n }, (_, i) => `c${i * 2 + 1}`).join("+");
        filters.push(`${voiceLabels.join("")}amerge=inputs=${n},pan=stereo|c0=${left}|c1=${right},atrim=duration=${total}[vb]`);
      }
      filters.push("[m]apad[mp]");
      if (mix.duck) {
        // The music drops while someone speaks and comes back up in the pauses.
        filters.push("[vb]asplit=2[vmix][vkey]");
        filters.push("[mp][vkey]sidechaincompress=threshold=0.03:ratio=8:attack=20:release=400[duck]");
        filters.push(`[duck][vmix]amerge=inputs=2,pan=stereo|c0=c0+c2|c1=c1+c3,atrim=duration=${total}[a]`);
      } else filters.push(`[mp][vb]amerge=inputs=2,pan=stereo|c0=c0+c2|c1=c1+c3,atrim=duration=${total}[a]`);
    }
    const video_out = drawn.length ? ["-map", "[vout]", "-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-pix_fmt", "yuv420p"] : ["-map", "0:v", "-c:v", "copy"];
    if (drawn.length) filters.push(`[0:v]${[...drawn, "format=yuv420p"].join(",")}[vout]`);
    const graph = filters.join(";");
    const script = path.join(dir, "graph.txt");
    if (graph.length > 50_000) fs.writeFileSync(script, graph);
    const graphArgs = graph.length > 50_000 ? ["-filter_complex_script", script] : ["-filter_complex", graph];
    await ffmpeg([...args, ...graphArgs, ...video_out, "-map", "[a]", "-c:a", "aac", "-b:a", "160k", "-t", String(total), "-movflags", "+faststart", input.outFile]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * One caption piece as a Shotstack HTML asset, placed like the FFmpeg drawtext
 * output: same font, size, colours, background, position and timing. Fades,
 * slides and pops map to Shotstack's own transitions.
 */
function shotstackText(p: TextPiece): object {
  const lineH = p.fontSize + p.lineSpacing;
  const pad = p.box?.border ?? 0;
  const height = Math.ceil(p.lines.length * lineH + 2 * pad);
  const rgba = (hex: string, a: number) => {
    const [r, g, bl] = [1, 3, 5].map((i) => parseInt(hex.replace("#", "").slice(i - 1, i + 1), 16));
    return `rgba(${r},${g},${bl},${a})`;
  };
  const esc = (x: string) => x.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const html = `<p>${p.lines.map(esc).join("<br/>")}</p>`;
  const fam = FONT_FAMILY[p.font];
  const deco = [
    p.box ? `background: ${rgba(p.box.color, p.box.opacity)}; padding: ${pad}px;` : "",
    p.outline ? `-webkit-text-stroke: ${p.outline.width}px ${p.outline.color}; paint-order: stroke fill;` : "",
    p.shadow ? `text-shadow: ${p.shadow.offset}px ${p.shadow.offset}px 0 ${rgba(p.shadow.color, p.shadow.opacity)};` : "",
  ].join(" ");
  const align = p.left != null ? `text-align: left; margin-left: ${Math.max(0, p.left - p.areaX)}px;` : "text-align: center;";
  const css = `p { font-family: '${fam.family}'; font-weight: ${fam.weight}; font-size: ${p.fontSize}px; line-height: ${lineH}px; color: ${rgba(p.color, p.textOpacity)}; ${deco} ${align} margin: 0; display: inline-block; white-space: pre; }`;
  // Shotstack positions from the frame centre in fractions of the frame (positive y is up).
  const cx = (p.areaX + p.areaW / 2) / FRAME.width - 0.5;
  const cy = 0.5 - (p.y - pad + height / 2) / FRAME.height;
  const transition = p.fx.popCenterY != null ? { in: "zoom" } : p.fx.slide ? { in: "slideUp" } : p.fx.fadeIn > 0 ? { in: "fade", ...(p.fx.fadeOut > 0 ? { out: "fade" } : {}) } : undefined;
  return { asset: { type: "html", html, css, width: p.areaW, height, position: "center" }, start: p.startS, length: Math.max(0.05, p.endS - p.startS), position: "center", offset: { x: Math.round(cx * 1000) / 1000, y: Math.round(cy * 1000) / 1000 }, ...(transition ? { transition } : {}) };
}

/** Shotstack's soundtrack: volume and fades from the music mix (Shotstack cannot duck under the voice). */
function shotstackSoundtrack(src: string, mix: MusicMix | null): object {
  const m = mix ?? { volume: "medium", fade_in: true, fade_out: true, duck: true };
  const effect = m.fade_in && m.fade_out ? "fadeInFadeOut" : m.fade_in ? "fadeIn" : m.fade_out ? "fadeOut" : undefined;
  // Shotstack has no ducking, so the music sits a little lower when it should duck.
  const volume = Math.round(VOLUME_GAIN[m.volume] * (m.duck ? 0.8 : 1) * 100) / 100;
  return { src, volume, ...(effect ? { effect } : {}) };
}

/** Shotstack assembly (when SHOTSTACK_API_KEY is set). Assets are passed as short-lived public URLs. */
export async function assembleWithShotstack(input: {
  scenes: (AssemblyScene & { clipUrl: string | null; photoUrl: string; voiceoverUrl: string | null })[];
  logoUrl: string | null;
  musicUrl: string | null;
  musicMix?: MusicMix | null;
  overlays: Overlay[];
  voiceTrackUrl?: { url: string; startS: number } | null;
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
    if (!input.voiceTrackUrl && s.voiceoverUrl) voice.push({ asset: { type: "audio", src: s.voiceoverUrl }, start, length: s.durationS });
    start += s.durationS;
  }
  // The same geometry as the FFmpeg path (caption-style.ts), so the two cannot drift.
  const pieces = textPieces(input.overlays);
  for (const p of pieces) text.push(shotstackText(p));
  const fontsUsed = [...new Set(pieces.map((p) => p.font))];
  if (input.voiceTrackUrl) voice.push({ asset: { type: "audio", src: input.voiceTrackUrl.url }, start: input.voiceTrackUrl.startS, length: Math.max(0.1, start - input.voiceTrackUrl.startS) });
  const tracks: object[] = [{ clips: text }];
  if (input.logoUrl) {
    const last = input.scenes[input.scenes.length - 1];
    if (last?.treatment === "end_card") tracks.push({ clips: [{ asset: { type: "image", src: input.logoUrl }, start: start - last.durationS, length: last.durationS, position: "center", offset: { y: 0.25 }, scale: 0.35 }] });
  }
  tracks.push({ clips: voice }, { clips: media });
  const body = {
    timeline: { fonts: fontsUsed.map((f) => ({ src: `${config.appUrl}/api/fonts/${fontFile(f)}` })), ...(input.musicUrl ? { soundtrack: shotstackSoundtrack(input.musicUrl, input.musicMix ?? null) } : {}), tracks: tracks.filter((t: any) => t.clips.length) },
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
