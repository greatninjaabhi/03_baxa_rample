// What text each scene shows (PRD v4 AM4-11). Computed at assembly time from
// stored scene data, so switching modes or presets needs no new storyboard
// version and no re-render.
import { fitText, subtitlePages, type CaptionStyle, type TextBox } from "./caption-style";
import { detailsToDraw, type DetailScene, type DetailSources } from "./details";

export interface PlanScene extends DetailScene {
  voiceover: string;
}

export interface PlannedText {
  lines: string[];
  box: TextBox;
  startS: number;
  endS: number;
  /** For tests and the project page: what this block is. */
  kind: "detail" | "overlay" | "subtitle";
}

export function planTexts(scenes: PlanScene[], style: CaptionStyle, brandColor: string | null, details: DetailSources): Map<number, PlannedText[]> {
  const out = new Map<number, PlannedText[]>(scenes.map((s) => [s.scene_order, []]));
  if (style.text_mode === "details_only") {
    // No subtitles: only verified, enabled business details, drawn from their source text.
    for (const d of detailsToDraw(scenes, details, style.details)) {
      const s = scenes.find((x) => x.scene_order === d.scene_order)!;
      const role = s.treatment === "end_card" ? "end_card" : "overlay";
      const blocks = d.text.split("\n");
      // Stack end-card lines as one block; wrap each detail line on its own.
      const fitted = blocks.map((b) => fitText(b, role, style, brandColor));
      const lines = fitted.flatMap((f) => f.lines).slice(0, 4);
      out.get(s.scene_order)!.push({ lines, box: fitted[0].box, startS: 0, endS: Number(s.duration_s), kind: "detail" });
    }
    return out;
  }
  // captions: v3 behavior, the overlay text the storyboard wrote plus subtitles of the spoken line.
  for (const s of scenes) {
    const list = out.get(s.scene_order)!;
    const d = Number(s.duration_s);
    if (s.on_screen_text.trim()) {
      const f = fitText(s.on_screen_text, s.treatment === "end_card" ? "end_card" : "overlay", style, brandColor);
      list.push({ lines: f.lines, box: f.box, startS: 0, endS: d, kind: "overlay" });
    }
    if (s.voiceover.trim()) {
      for (const p of subtitlePages(s.voiceover, d, style, brandColor)) list.push({ lines: p.lines, box: p.box, startS: p.startS, endS: p.endS, kind: "subtitle" });
    }
  }
  return out;
}

export type VoiceMode = "continuous" | "per_scene";
export const VOICE_MODES: VoiceMode[] = ["continuous", "per_scene"];
/** A continuous voiceover starts this long after the video does, and ends this long before. */
export const VOICE_LEAD_S = 0.25;
export const VOICE_TAIL_S = 0.25;

export interface SpokenWord {
  startMs: number;
  endMs: number;
}

/**
 * When each scene's words are spoken in a continuous voiceover, on video time.
 * Uses the voice provider's word timings when they line up with the script;
 * otherwise spreads the audio over the scenes by length of text.
 */
export function speechWindows(lines: string[], audioMs: number, words: SpokenWord[] | null, leadS = VOICE_LEAD_S): ({ startS: number; endS: number } | null)[] {
  const counts = lines.map((l) => (l.trim() ? l.trim().split(/\s+/).length : 0));
  const total = counts.reduce((a, b) => a + b, 0);
  const r2 = (x: number) => Math.round(x * 100) / 100;
  if (words && words.length === total && total > 0) {
    let k = 0;
    return counts.map((n) => {
      if (!n) return null;
      const w = { startS: r2(leadS + words[k].startMs / 1000), endS: r2(leadS + words[k + n - 1].endMs / 1000) };
      k += n;
      return w;
    });
  }
  const chars = lines.map((l) => (l.trim() ? l.trim().length + 1 : 0));
  const sum = chars.reduce((a, b) => a + b, 0) || 1;
  let t = leadS;
  return chars.map((c) => {
    if (!c) return null;
    const len = (c / sum) * (audioMs / 1000);
    const w = { startS: r2(t), endS: r2(t + len) };
    t += len;
    return w;
  });
}

/**
 * The text layer drawn over the finished video (on video time). Text is never
 * part of the animated clips: changing it, or the voiceover, only re-assembles.
 * With a continuous voiceover, subtitles follow when each line is actually spoken
 * (they may run across a cut); otherwise they sit inside their scene.
 */
export function planOverlays(
  scenes: PlanScene[],
  style: CaptionStyle,
  brandColor: string | null,
  details: DetailSources,
  opts: { voiceMode: VoiceMode; windows?: ({ startS: number; endS: number } | null)[] | null } = { voiceMode: "per_scene" },
): (PlannedText & { scene_order: number })[] {
  const ordered = [...scenes].sort((a, b) => a.scene_order - b.scene_order);
  const starts: number[] = [];
  let t = 0;
  for (const s of ordered) {
    starts.push(t);
    t += Number(s.duration_s);
  }
  const total = t;
  const perScene = planTexts(ordered, style, brandColor, details);
  const out: (PlannedText & { scene_order: number })[] = [];
  const windows = opts.voiceMode === "continuous" ? opts.windows ?? null : null;
  ordered.forEach((s, i) => {
    for (const b of perScene.get(s.scene_order) ?? []) {
      if (b.kind === "subtitle" && windows) continue; // placed below from the spoken timing
      out.push({ ...b, startS: round2(starts[i] + b.startS), endS: round2(Math.min(total, starts[i] + b.endS)), scene_order: s.scene_order });
    }
  });
  if (windows && style.text_mode === "captions") {
    ordered.forEach((s, i) => {
      const w = windows[i];
      if (!w || !s.voiceover.trim()) return;
      // Hold the subtitle until the next line starts, so it does not blink off in a short pause.
      const next = windows.slice(i + 1).find((x) => x);
      const end = Math.min(total, Math.max(w.endS, next ? next.startS : w.endS + 0.6));
      const start = Math.min(w.startS, end - 0.1);
      for (const p of subtitlePages(s.voiceover, Math.max(0.2, end - start), style, brandColor)) {
        out.push({ lines: p.lines, box: p.box, startS: round2(start + p.startS), endS: round2(Math.min(total, start + p.endS)), kind: "subtitle", scene_order: s.scene_order });
      }
    });
  }
  return out;
}

const round2 = (x: number) => Math.round(x * 100) / 100;
