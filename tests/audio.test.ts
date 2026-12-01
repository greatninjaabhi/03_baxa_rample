// Videos with no voiceover and no licensed music are silent: no generated tone or hum.
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { assembleWithFfmpeg } from "@/lib/server/media/assembly";
import { ffmpegPath, probe } from "@/lib/server/media/ffmpeg";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rample-audio-"));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

function clip(name: string, withTone = false): string {
  const f = path.join(tmp, name);
  const audio = withTone ? ["-f", "lavfi", "-i", "sine=frequency=440:duration=2", "-shortest"] : [];
  execFileSync(ffmpegPath(), ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=720x1280:rate=30:duration=2", ...audio, "-pix_fmt", "yuv420p", f]);
  return f;
}

/** Peak level of the audio track in dB (-91 dB is digital silence). */
function maxVolume(file: string): number {
  const r = spawnSync(ffmpegPath(), ["-hide_banner", "-nostats", "-i", file, "-af", "volumedetect", "-f", "null", "-"], { encoding: "utf8" });
  const m = /max_volume:\s*(-?[\d.]+|-inf) dB/.exec(String(r.stderr));
  if (!m) throw new Error(`no volumedetect output: ${String(r.stderr).slice(-300)}`);
  return m[1] === "-inf" ? -Infinity : Number(m[1]);
}

describe("audio bed", () => {
  it("no voiceover and no music tracks: the video has a silent audio track", async () => {
    const saved = { t: process.env.MUSIC_TRACKS, u: process.env.MUSIC_URL };
    delete process.env.MUSIC_TRACKS;
    delete process.env.MUSIC_URL;
    try {
      const out = path.join(tmp, "silent.mp4");
      const scene = (order: number, file: string) => ({ order, durationS: 2, treatment: "animate" as const, clipFile: file, photoFile: file, onScreenText: "", voiceover: "", voiceoverFile: null });
      // Even a clip that came back from the model with sound is not heard: only voiceover and music are mixed.
      await assembleWithFfmpeg({ scenes: [scene(1, clip("a.mp4")), scene(2, clip("b.mp4", true))], logoFile: null, musicMood: "upbeat", outFile: out, overlays: [] });
      const pr = await probe(out);
      expect(pr.hasAudio).toBe(true);
      expect(Math.abs(pr.durationS! - 4)).toBeLessThanOrEqual(0.2);
      expect(maxVolume(out)).toBeLessThanOrEqual(-80);
    } finally {
      if (saved.t !== undefined) process.env.MUSIC_TRACKS = saved.t;
      if (saved.u !== undefined) process.env.MUSIC_URL = saved.u;
    }
  });
});
