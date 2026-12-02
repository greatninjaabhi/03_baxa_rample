// FFmpeg/ffprobe helpers. Used for photo derivatives, mock clips, the built-in
// assembler, and the final-video technical check (FR-32).
import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import type { ProbeResult } from "../../core/automation-rules";

function works(bin: string): boolean {
  try {
    execFileSync(bin, ["-version"], { stdio: "ignore", timeout: 10_000 });
    return true;
  } catch {
    return false;
  }
}

/** The static FFmpeg build from @ffmpeg-installer, copied to /tmp when the deployed file is not executable. */
function bundledFfmpeg(): string | null {
  try {
    const req = createRequire(import.meta.url);
    const src = (req("@ffmpeg-installer/ffmpeg") as { path: string }).path;
    if (works(src)) return src;
    const dest = path.join(os.tmpdir(), "rample-bin", "ffmpeg");
    if (!fs.existsSync(dest)) {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(src, dest);
    }
    fs.chmodSync(dest, 0o755);
    return works(dest) ? dest : null;
  } catch {
    return null;
  }
}

let ffmpegBin: string | undefined;
let ffprobeBin: string | null | undefined;

/** FFMPEG_PATH, else the system ffmpeg (has every filter, including flite), else the bundled build (Vercel). */
export function ffmpegPath(): string {
  if (ffmpegBin === undefined) {
    ffmpegBin = process.env.FFMPEG_PATH || (works("ffmpeg") ? "ffmpeg" : bundledFfmpeg() ?? "ffmpeg");
  }
  return ffmpegBin;
}

/** FFPROBE_PATH or the system ffprobe; null when neither exists, and probe() reads ffmpeg's output instead. */
function ffprobePath(): string | null {
  if (ffprobeBin === undefined) {
    ffprobeBin = process.env.FFPROBE_PATH || (works("ffprobe") ? "ffprobe" : null);
  }
  return ffprobeBin;
}

export function run(bin: string, args: string[], timeoutMs = 300_000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(`${path.basename(bin)} failed: ${String(stderr).split("\n").slice(-6).join(" ")}`));
      else resolve(String(stdout));
    });
  });
}

export const ffmpeg = (args: string[], timeoutMs?: number) => run(ffmpegPath(), ["-hide_banner", "-loglevel", "error", "-y", ...args], timeoutMs);

/**
 * Input options for files people upload. A crafted "photo" or "song" can be a playlist
 * (HLS, concat) that makes FFmpeg fetch internal URLs or read local files, so uploads are
 * read from local files only, by the image and audio demuxers only.
 */
export const SAFE_INPUT = [
  "-protocol_whitelist", "file",
  "-format_whitelist", "image2,png_pipe,jpeg_pipe,webp_pipe,bmp_pipe,tiff_pipe,gif,mov,mp4,m4a,3gp,3g2,mj2,heif,mp3,wav,aac,flac,ogg",
];

export function tmpDir(prefix = "rample-"): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export async function probe(file: string): Promise<ProbeResult & { raw?: unknown }> {
  const ffprobe = ffprobePath();
  if (!ffprobe) return probeWithFfmpeg(file);
  const out = await run(ffprobe, ["-v", "error", ...SAFE_INPUT, "-print_format", "json", "-show_streams", "-show_format", file]);
  const j = JSON.parse(out) as { streams?: { codec_type: string; width?: number; height?: number }[]; format?: { duration?: string } };
  const video = j.streams?.find((s) => s.codec_type === "video");
  const audio = j.streams?.find((s) => s.codec_type === "audio");
  const d = j.format?.duration ? Number(j.format.duration) : NaN;
  return { durationS: Number.isFinite(d) ? Math.round(d * 100) / 100 : null, width: video?.width ?? null, height: video?.height ?? null, hasAudio: Boolean(audio) };
}

/** Reads duration, size and audio presence from `ffmpeg -i` (used where ffprobe is not installed). */
export async function probeWithFfmpeg(file: string): Promise<ProbeResult> {
  const info = await new Promise<string>((resolve, reject) => {
    // With no output file ffmpeg exits non-zero after printing the input's details to stderr.
    execFile(ffmpegPath(), ["-hide_banner", ...SAFE_INPUT, "-i", file], { timeout: 60_000, maxBuffer: 8 * 1024 * 1024 }, (err, _stdout, stderr) => {
      const text = String(stderr);
      if (/Input #0/.test(text)) resolve(text);
      else reject(new Error(`ffmpeg could not read ${path.basename(file)}: ${text.split("\n").slice(-3).join(" ") || String(err)}`));
    });
  });
  const dm = info.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  const durationS = dm ? Math.round((Number(dm[1]) * 3600 + Number(dm[2]) * 60 + Number(dm[3])) * 100) / 100 : null;
  const videoLine = info.split("\n").find((l) => /Stream #.*Video:/.test(l));
  const sm = videoLine?.replace(/\[[^\]]*\]/g, "").match(/,\s*(\d{2,5})x(\d{2,5})\b/);
  return {
    durationS: durationS && durationS > 0 ? durationS : null,
    width: sm ? Number(sm[1]) : null,
    height: sm ? Number(sm[2]) : null,
    hasAudio: /Stream #.*Audio:/.test(info),
  };
}

export async function imageSize(file: string): Promise<{ width: number; height: number }> {
  const p = await probe(file);
  if (!p.width || !p.height) throw new Error("Could not read the image size.");
  return { width: p.width, height: p.height };
}

/** Three versions per photo: original, 1080x1920 crop, thumbnail (Section 4). */
export async function makeDerivatives(input: string, outDir: string): Promise<{ crop: string; thumb: string; tagJpeg: string }> {
  const crop = path.join(outDir, "crop.jpg");
  const thumb = path.join(outDir, "thumb.jpg");
  const tagJpeg = path.join(outDir, "tag.jpg");
  await ffmpeg([...SAFE_INPUT, "-i", input, "-vf", "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920", "-frames:v", "1", "-q:v", "3", crop]);
  await ffmpeg([...SAFE_INPUT, "-i", input, "-vf", "scale=270:480:force_original_aspect_ratio=increase,crop=270:480", "-frames:v", "1", "-q:v", "5", thumb]);
  await ffmpeg([...SAFE_INPUT, "-i", input, "-vf", "scale='min(1024,iw)':-2", "-frames:v", "1", "-q:v", "4", tagJpeg]);
  return { crop, thumb, tagJpeg };
}

export async function posterFrame(video: string, out: string): Promise<void> {
  await ffmpeg(["-ss", "0.5", "-i", video, "-frames:v", "1", "-q:v", "4", out]);
}
