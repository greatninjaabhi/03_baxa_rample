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
