// Caption customization: font, colors, size, background, placement and animation.
// Older styles keep their look; every option renders; the preview and the video
// share the same timed pieces.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  ANIMATIONS, BACKGROUNDS, CAPTION_Y, DEFAULT_CAPTION_STYLE, FONTS, FRAME, blockHeight, fitText, karaokeColor, normalizeCaptionStyle, readability, subtitlePages, textBox, textWidth,
} from "@/lib/core/caption-style";
import { compileBlock, pieceAt, popScale } from "@/lib/core/caption-anim";
import { clearOfSubtitles, planOverlays } from "@/lib/core/text-plan";
import { assembleWithFfmpeg, fontPathFor, textPieces } from "@/lib/server/media/assembly";
import { ffmpegPath, probe } from "@/lib/server/media/ffmpeg";
import { mockAi } from "@/lib/server/ai/mock";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rample-captions-"));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
const LINE = "Fresh fades and sharp lines all week long at the best chair in town";

describe("caption style", () => {
  it("an older saved style keeps its look: new options default to the original", () => {
    const old = normalizeCaptionStyle({ text_mode: "captions", preset: null, position: "middle", size: "medium", color: "light_on_dark" });
    expect(old).toMatchObject({ font: "classic", background: "box", animation: "none", caption_position: null, text_color: null, uppercase: false });
    expect(normalizeCaptionStyle({})).toEqual(DEFAULT_CAPTION_STYLE);
    expect(textBox("subtitle", old, null)).toMatchObject({ fontSize: 46, yFrac: 0.8, font: "classic", background: "box" });
  });

  it("rejects bad values instead of storing them", () => {
    const s = normalizeCaptionStyle({ font: "comic-sans", text_color: "red", bg_opacity: 7, animation: "spin", caption_position: "left" });
    expect(s.font).toBe("classic");
    expect(s.text_color).toBeNull();
    expect(s.bg_opacity).toBe(1);
    expect(s.animation).toBe("none");
    expect(s.caption_position).toBe("lower");
  });

  it("the owner's colors and size win", () => {
    const s = normalizeCaptionStyle({ text_mode: "captions", preset: "reels_safe", text_color: "#ffd400", bg_color: "#2b59c3", bg_opacity: 0.9, size: "xl" });
    const b = textBox("subtitle", s, null);
    expect(b).toMatchObject({ fontColor: "#ffd400", boxColor: "#2b59c3", boxOpacity: 0.9 });
    expect(b.fontSize).toBeGreaterThan(textBox("subtitle", { ...s, size: "large" }, null).fontSize);
  });

  it("every font wraps by its real width, inside the line, never changing the words", () => {
    for (const font of FONTS) {
      const s = normalizeCaptionStyle({ text_mode: "captions", preset: "reels_safe", font, size: "large" });
      const f = fitText(LINE, "subtitle", s, null);
      expect(f.lines.join(" "), font).toBe(LINE);
      for (const l of f.lines) expect(textWidth(l, font, f.box.fontSize), `${font}: ${l}`).toBeLessThanOrEqual(f.box.areaW - 2 * f.box.boxBorder + 1);
      expect(fs.existsSync(fontPathFor(font)), font).toBe(true);
    }
    expect(fitText("walk in", "overlay", normalizeCaptionStyle({ uppercase: true }), null).lines).toEqual(["WALK IN"]);
  });

  it("captions go where the owner puts them, and the headline moves out of the way", () => {
    for (const pos of ["top", "upper", "middle", "lower", "bottom"] as const) {
      const s = normalizeCaptionStyle({ text_mode: "captions", preset: "reels_safe", caption_position: pos });
      const [page] = subtitlePages("Walk in any day", 3, s, null);
      const centre = page.box.yFrac + blockHeight(page.box, page.lines.length) / FRAME.height / 2;
      expect(Math.abs(centre - CAPTION_Y[pos]), pos).toBeLessThan(0.02);
    }
    // Headline and captions both in the middle: the headline moves below the captions.
    const s = normalizeCaptionStyle({ text_mode: "captions", preset: "reels_safe", caption_position: "middle", position: "middle" });
    const head = fitText("Fresh Fades", "overlay", s, null);
    expect(head.box.yFrac).toBeLessThan(CAPTION_Y.middle + 0.09); // they would overlap
    const moved = clearOfSubtitles(head.box, head.lines.length, s, null);
    expect(moved.yFrac).toBeGreaterThan(CAPTION_Y.middle + 0.09);
    // Already clear: left alone.
    const apart = normalizeCaptionStyle({ text_mode: "captions", preset: "reels_safe", caption_position: "lower", position: "upper" });
    const h2 = fitText("Fresh Fades", "overlay", apart, null);
    expect(clearOfSubtitles(h2.box, h2.lines.length, apart, null)).toEqual(h2.box);
  });

  it("warns when words would be hard to read", () => {
    expect(readability(textBox("overlay", normalizeCaptionStyle({ text_color: "#222222", bg_color: "#000000", bg_opacity: 1 }), null)).ok).toBe(false);
    expect(readability(textBox("overlay", normalizeCaptionStyle({ background: "none" }), null)).ok).toBe(false);
    expect(readability(textBox("overlay", normalizeCaptionStyle({ background: "outline", text_color: "#ffd400" }), null)).ok).toBe(true);
  });
});

describe("caption animation", () => {
  const style = (animation: string, extra: object = {}) => normalizeCaptionStyle({ text_mode: "captions", preset: "reels_safe", animation, ...extra });
  const block = (animation: string, extra: object = {}) => {
    const f = fitText(LINE, "subtitle", style(animation, extra), null);
    return compileBlock({ lines: f.lines, box: f.box, startS: 2, endS: 6, role: "subtitle" }, style(animation, extra).animation);
  };

  it("every animation stays inside its time on screen", () => {
    for (const a of ANIMATIONS) for (const bg of BACKGROUNDS) {
      const pieces = block(a, { background: bg });
      expect(pieces.length, `${a}/${bg}`).toBeGreaterThan(0);
      for (const p of pieces) {
        expect(p.startS).toBeGreaterThanOrEqual(2);
        expect(p.endS).toBeLessThanOrEqual(6);
        expect(p.endS).toBeGreaterThan(p.startS);
      }
    }
  });

  it("word by word and typewriter end on the full line; big words show at most 3 words", () => {
    const words = block("word_by_word", { background: "outline" });
    const finals = words.filter((p) => p.endS === 6).map((p) => p.text).join(" ");
    expect(finals.replace(/\s+/g, " ")).toBe(LINE);
    const typed = block("typewriter", { background: "outline" });
    expect(typed.length).toBeLessThanOrEqual(28 + 3);
    expect(typed.filter((p) => p.endS === 6).map((p) => p.text).join(" ")).toBe(LINE);
    for (const p of block("one_word")) expect(p.text.split(" ").length).toBeLessThanOrEqual(3);
  });

  it("karaoke repaints spoken words in a color that stands out from the text", () => {
    const pieces = block("karaoke", { text_color: "#ffd400" });
    const lit = pieces.filter((p) => p.color !== "#ffd400");
    expect(lit.length).toBeGreaterThan(3);
    expect(karaokeColor({ fontColor: "#ffd400", highlightColor: "#ffd400" })).toBe("#ffffff");
    expect(karaokeColor({ fontColor: "#ffffff", highlightColor: "#ffd400" })).toBe("#ffd400");
  });

  it("fade, slide and pop move the same way in the preview as in the video", () => {
    const [fade] = block("fade", { background: "outline" });
    expect(pieceAt(fade, 2).alpha).toBe(0);
    expect(pieceAt(fade, 3).alpha).toBe(1);
    const [slide] = block("slide", { background: "outline" });
    expect(pieceAt(slide, 2).dy).toBeGreaterThan(40);
    expect(pieceAt(slide, 2.5).dy).toBe(0);
    expect(popScale(0)).toBeCloseTo(0.7);
    expect(Math.max(...[0.1, 0.15, 0.17, 0.2].map(popScale))).toBeGreaterThan(1);
    expect(popScale(1)).toBe(1);
  });

  it("headlines never use word-timed effects", () => {
    const f = fitText("Fresh Fades", "overlay", style("karaoke"), null);
    const pieces = compileBlock({ lines: f.lines, box: f.box, startS: 0, endS: 3, role: "overlay" }, "karaoke");
    expect(pieces.every((p) => p.fx.popCenterY != null)).toBe(true);
  });
});

describe("rendering", () => {
  it("draws every font, background and animation in one video", async () => {
    const clip = path.join(tmp, "c.mp4");
    execFileSync(ffmpegPath(), ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=720x1280:rate=30:duration=3", "-pix_fmt", "yuv420p", clip]);
    const scenes = [1, 2, 3].map((o) => ({ scene_order: o, role: "showcase", duration_s: 3, treatment: "animate" as const, on_screen_text: `Headline ${o}`, voiceover: "Fresh fades and sharp lines all week long", detail_kind: "none" as const, detail_text: null }));
    const details = { offer: null, services: [], address: "", hours: "", promotionDays: [], cta: "" };
    const overlays = ANIMATIONS.flatMap((animation, i) =>
      planOverlays(scenes, normalizeCaptionStyle({ text_mode: "captions", preset: "reels_safe", animation, font: FONTS[i % FONTS.length], background: BACKGROUNDS[i % BACKGROUNDS.length], caption_position: "middle", uppercase: i % 2 === 0 }), null, details, { voiceMode: "per_scene" }),
    );
    expect(textPieces(overlays).length).toBeGreaterThan(50);
    const out = path.join(tmp, "all.mp4");
    await assembleWithFfmpeg({ scenes: [1, 2, 3].map((o) => ({ order: o, durationS: 3, treatment: "animate" as const, clipFile: clip, photoFile: clip, onScreenText: "", voiceover: "", voiceoverFile: null })), logoFile: null, musicMood: "upbeat", outFile: out, overlays });
    const pr = await probe(out);
    expect(pr.width).toBe(1080);
    expect(Math.abs(pr.durationS! - 9)).toBeLessThanOrEqual(0.2);
  }, 120_000);
});

describe("Ask Rample", () => {
  it("understands caption look requests", async () => {
    const plan = await mockAi.planEdit({ instruction: "Make the captions yellow with karaoke at the top and all caps", video: { scenes: [], caption: "", hashtags: [], text_style: {}, voice_mode: "continuous" }, business: {}, photos: [] } as never);
    expect(plan.text_style).toMatchObject({ text_color: "#ffd400", animation: "karaoke", caption_position: "top", uppercase: true });
  });
});
