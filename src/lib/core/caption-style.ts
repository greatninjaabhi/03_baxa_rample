// Every number that controls on-screen text appearance (PRD v4 AM4-11). Both
// assembly paths (FFmpeg and Shotstack) and the live preview read the geometry
// from here, so they cannot drift. Owners choose a font, colors, size,
// background, placement and animation; anything they leave alone keeps the
// original look, so older videos re-assemble exactly as before.
import { FONT_METRICS } from "./font-metrics";

export const TEXT_MODES = ["details_only", "captions"] as const;
export type TextMode = (typeof TEXT_MODES)[number];
export const PRESETS = ["classic", "reels_safe", "bold", "minimal", "brand"] as const;
export type Preset = (typeof PRESETS)[number];
/** Where headline and business-detail text sits. */
export const POSITIONS = ["lower", "middle", "upper"] as const;
export type Position = (typeof POSITIONS)[number];
/** Where subtitles of the voiceover sit. */
export const CAPTION_POSITIONS = ["top", "upper", "middle", "lower", "bottom"] as const;
export type CaptionPosition = (typeof CAPTION_POSITIONS)[number];
export const SIZES = ["small", "medium", "large", "xl"] as const;
export type Size = (typeof SIZES)[number];
export const COLORS = ["light_on_dark", "dark_on_light", "brand"] as const;
export type ColorChoice = (typeof COLORS)[number];
export const FONTS = ["classic", "modern", "headline", "rounded", "elegant", "marker", "script", "typewriter"] as const;
export type FontId = (typeof FONTS)[number];
export const BACKGROUNDS = ["box", "highlight", "outline", "shadow", "none"] as const;
export type Background = (typeof BACKGROUNDS)[number];
export const ANIMATIONS = ["none", "fade", "slide", "pop", "typewriter", "word_by_word", "karaoke", "one_word"] as const;
export type Animation = (typeof ANIMATIONS)[number];

export const FONT_LABEL: Record<FontId, string> = {
  classic: "Classic",
  modern: "Modern",
  headline: "Headline",
  rounded: "Rounded",
  elegant: "Elegant",
  marker: "Marker",
  script: "Script",
  typewriter: "Typewriter",
};
export const BACKGROUND_LABEL: Record<Background, string> = { box: "Box", highlight: "Highlight", outline: "Outline", shadow: "Shadow", none: "None" };
export const ANIMATION_LABEL: Record<Animation, { name: string; hint: string }> = {
  none: { name: "None", hint: "Appears and stays still" },
  fade: { name: "Fade", hint: "Fades in and out" },
  slide: { name: "Slide up", hint: "Slides up into place" },
  pop: { name: "Pop", hint: "Pops in with a little bounce" },
  typewriter: { name: "Typewriter", hint: "Letters type out" },
  word_by_word: { name: "Word by word", hint: "Words appear as they are spoken" },
  karaoke: { name: "Karaoke", hint: "Words light up as they are spoken" },
  one_word: { name: "Big words", hint: "A few big words at a time" },
};
export const POSITION_LABEL: Record<CaptionPosition, string> = { top: "Top", upper: "Upper", middle: "Middle", lower: "Lower", bottom: "Bottom" };

/** The family name inside each font file (Shotstack loads the file and refers to it by this name). */
export const FONT_FAMILY: Record<FontId, { family: string; weight: number }> = {
  classic: { family: "DejaVu Sans", weight: 700 },
  modern: { family: "Montserrat ExtraBold", weight: 400 },
  headline: { family: "Anton", weight: 400 },
  rounded: { family: "Fredoka SemiBold", weight: 400 },
  elegant: { family: "Playfair Display", weight: 700 },
  marker: { family: "Permanent Marker", weight: 400 },
  script: { family: "Pacifico", weight: 400 },
  typewriter: { family: "Courier Prime", weight: 700 },
};

export function fontFile(font: FontId): string {
  return FONT_METRICS[font].file;
}

export interface EnabledDetails {
  offer: boolean;
  address: boolean;
  hours: boolean;
  cta: boolean;
}

export interface CaptionStyle {
  text_mode: TextMode;
  details: EnabledDetails;
  /** null: classic for subtitles in captions mode, reels_safe for detail overlays (the defaults). */
  preset: Preset | null;
  /** Headline and detail text. */
  position: Position;
  size: Size;
  color: ColorChoice;
  font: FontId;
  /** Subtitles; null keeps the preset's place (the original look). */
  caption_position: CaptionPosition | null;
  /** #rrggbb overrides; null keeps the color choice above. */
  text_color: string | null;
  background: Background;
  bg_color: string | null;
  /** 0.2 to 1; null keeps the preset's opacity. */
  bg_opacity: number | null;
  animation: Animation;
  /** Karaoke: the color a word turns as it is spoken. */
  highlight_color: string | null;
  uppercase: boolean;
}

export const DEFAULT_CAPTION_STYLE: CaptionStyle = {
  text_mode: "details_only",
  details: { offer: true, address: true, hours: true, cta: true },
  preset: null,
  position: "middle",
  size: "medium",
  color: "light_on_dark",
  font: "classic",
  caption_position: null,
  text_color: null,
  background: "box",
  bg_color: null,
  bg_opacity: null,
  animation: "none",
  highlight_color: null,
  uppercase: false,
};

const pick = <T extends string>(v: unknown, allowed: readonly T[], fallback: T): T => (allowed.includes(v as T) ? (v as T) : fallback);
const hex = (v: unknown): string | null => (typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v.trim()) ? v.trim().toLowerCase() : null);

export function normalizeCaptionStyle(raw: unknown): CaptionStyle {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const d = (r.details && typeof r.details === "object" ? r.details : {}) as Record<string, unknown>;
  const flag = (k: keyof EnabledDetails) => (typeof d[k] === "boolean" ? (d[k] as boolean) : true);
  const op = typeof r.bg_opacity === "number" ? r.bg_opacity : typeof r.bg_opacity === "string" && r.bg_opacity !== "" ? Number(r.bg_opacity) : NaN;
  return {
    text_mode: pick(r.text_mode, TEXT_MODES, "details_only"),
    details: { offer: flag("offer"), address: flag("address"), hours: flag("hours"), cta: flag("cta") },
    preset: r.preset == null || r.preset === "" ? null : pick(r.preset, PRESETS, "reels_safe"),
    position: pick(r.position, POSITIONS, "middle"),
    size: pick(r.size, SIZES, "medium"),
    color: pick(r.color, COLORS, "light_on_dark"),
    font: pick(r.font, FONTS, "classic"),
    caption_position: r.caption_position == null || r.caption_position === "" ? null : pick(r.caption_position, CAPTION_POSITIONS, "lower"),
    text_color: hex(r.text_color),
    background: pick(r.background, BACKGROUNDS, "box"),
    bg_color: hex(r.bg_color),
    bg_opacity: Number.isFinite(op) ? Math.min(1, Math.max(0.2, Math.round(op * 100) / 100)) : null,
    animation: pick(r.animation, ANIMATIONS, "none"),
    highlight_color: hex(r.highlight_color),
    uppercase: r.uppercase === true || r.uppercase === "on" || r.uppercase === "true",
  };
}

export type TextRole = "subtitle" | "overlay" | "end_card";

export interface TextBox {
  preset: Preset;
  font: FontId;
  fontSize: number;
  fontColor: string; // #rrggbb
  boxColor: string; // #rrggbb (also the outline color for the outline background)
  boxOpacity: number; // 0..1
  boxBorder: number; // padding in px
  lineSpacing: number;
  background: Background;
  uppercase: boolean;
  highlightColor: string;
  /** Left edge and width of the area the text is centred in. */
  areaX: number;
  areaW: number;
  /** Top of the text block as a fraction of the 1920 px height. */
  yFrac: number;
  /** The block must end above this fraction of the height (the safe area). */
  maxYFrac: number;
  maxLines: number;
  /** Subtitles placed by the owner: yFrac is the block's centre until fitText places it. */
  centered?: boolean;
}

export const FRAME = { width: 1080, height: 1920 } as const;

/**
 * Instagram Reels covers roughly the top 220 px (header), the bottom 35 percent
 * (caption, username, audio) and a 150 px strip on the right (buttons). This
 * is our reading of Instagram's safe-zone guidance; re-verify it (Q11).
 */
export const REELS_SAFE = { top: 0.12, bottom: 0.65, left: 60, right: 150 } as const;

const SIZE_STEPS: Size[] = [...SIZES];
const SAFE_SIZE: Record<Size, number> = { small: 46, medium: 56, large: 68, xl: 82 };
const CLASSIC_SCALE: Record<Size, number> = { small: 0.85, medium: 1, large: 1.2, xl: 1.45 };
const SAFE_Y: Record<Position, number> = { upper: 0.15, middle: 0.38, lower: 0.52 };
/** Where subtitles sit when the owner chooses: the centre of the block, as a fraction of the height. */
export const CAPTION_Y: Record<CaptionPosition, number> = { top: 0.2, upper: 0.31, middle: 0.45, lower: 0.57, bottom: 0.8 };

/** Text is white or near-black on its box; the brand preset picks by luminance. */
const WHITE = "#ffffff";
const INK = "#111111";
export const DEFAULT_HIGHLIGHT = "#ffd400";

export function hexToRgb(hex: string): [number, number, number] | null {
  const h = hex.trim().replace(/^#/, "");
  const full = h.length === 3 ? h.split("").map((c) => c + c).join("") : h.slice(0, 6);
  if (!/^[0-9a-f]{6}$/i.test(full)) return null;
  return [parseInt(full.slice(0, 2), 16), parseInt(full.slice(2, 4), 16), parseInt(full.slice(4, 6), 16)];
}

const toHex = ([r, g, b]: [number, number, number]) => `#${[r, g, b].map((x) => Math.round(x).toString(16).padStart(2, "0")).join("")}`;

export function relativeLuminance(hex: string): number {
  const rgb = hexToRgb(hex) ?? [0, 0, 0];
  const lin = rgb.map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
}

export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/**
 * The worst-case colour behind the text: a partly transparent box over the
 * least helpful video pixel (white behind a dark box, black behind a light one).
 */
export function effectiveBoxColor(box: Pick<TextBox, "boxColor" | "boxOpacity">): string {
  const rgb = hexToRgb(box.boxColor) ?? [0, 0, 0];
  const behind = relativeLuminance(box.boxColor) < 0.5 ? 255 : 0;
  return toHex(rgb.map((c) => box.boxOpacity * c + (1 - box.boxOpacity) * behind) as [number, number, number]);
}

export function textContrast(box: Pick<TextBox, "fontColor" | "boxColor" | "boxOpacity">): number {
  return contrastRatio(box.fontColor, effectiveBoxColor(box));
}

/**
 * Whether the chosen look is easy to read on any video, and if not, why. A box or
 * highlight must reach 4.5:1 against its worst case; outlines and shadows only need
 * the text and its edge to differ; no background at all depends on the video.
 */
export function readability(box: Pick<TextBox, "fontColor" | "boxColor" | "boxOpacity" | "background">): { ok: boolean; note: string | null } {
  if (box.background === "none") return { ok: false, note: "Without a background, words can be hard to read on busy or bright scenes." };
  if (box.background === "outline" || box.background === "shadow") {
    const edge = box.background === "shadow" ? "#000000" : box.boxColor;
    return contrastRatio(box.fontColor, edge) >= 3 ? { ok: true, note: null } : { ok: false, note: "The text and its edge are too alike; pick a lighter text or a darker edge." };
  }
  return textContrast(box) >= MIN_CONTRAST ? { ok: true, note: null } : { ok: false, note: "The text and background are too alike to read easily. Try a darker background or lighter text." };
}

/** The karaoke light-up color: the owner's choice, or yellow (white when the text itself is yellow-ish). */
export function karaokeColor(box: Pick<TextBox, "fontColor" | "highlightColor">): string {
  if (contrastRatio(box.highlightColor, box.fontColor) >= 1.4) return box.highlightColor;
  return contrastRatio("#ffffff", box.fontColor) >= 1.4 ? "#ffffff" : DEFAULT_HIGHLIGHT;
}

/** Resolves the preset used for a role: an owner-chosen preset applies to all text; otherwise the defaults. */
export function presetFor(role: TextRole, style: CaptionStyle, brandColor: string | null): Preset {
  // No preset chosen: captions mode looks exactly like v3 (classic); detail overlays use reels_safe.
  let p: Preset = style.preset ?? (role === "subtitle" || style.text_mode === "captions" ? "classic" : "reels_safe");
  if (p === "brand" && !hexToRgb(brandColor ?? "")) p = "classic"; // no brand colour: fall back to classic
  return p;
}

function colors(style: CaptionStyle, preset: Preset, brandColor: string | null, defaultOpacity: number): Pick<TextBox, "fontColor" | "boxColor" | "boxOpacity"> {
  const brand = hexToRgb(brandColor ?? "") ? toHex(hexToRgb(brandColor!)!) : null;
  let c: Pick<TextBox, "fontColor" | "boxColor" | "boxOpacity">;
  if (preset === "brand" || (style.color === "brand" && brand)) {
    // An opaque brand box with pure white or pure black text: whichever contrasts
    // more always reaches at least 4.58:1, whatever the brand colour.
    const box = brand ?? "#000000";
    const text = contrastRatio(WHITE, box) >= contrastRatio("#000000", box) ? WHITE : "#000000";
    c = { fontColor: text, boxColor: box, boxOpacity: 1 };
  } else if (style.color === "dark_on_light") c = { fontColor: INK, boxColor: "#ffffff", boxOpacity: 0.85 };
  else c = { fontColor: WHITE, boxColor: "#000000", boxOpacity: defaultOpacity };
  // The owner's own colors win over the color choice.
  if (style.text_color) c.fontColor = style.text_color;
  if (style.bg_color) c.boxColor = style.bg_color;
  else if (style.background === "outline" && style.text_color) c.boxColor = relativeLuminance(style.text_color) > 0.4 ? "#000000" : "#ffffff";
  if (style.bg_opacity != null) c.boxOpacity = style.bg_opacity;
  return c;
}

/** Extra line spacing for fonts that are taller than DejaVu Sans (script and display fonts). */
function fontSpacing(font: FontId, fontSize: number): number {
  const m = FONT_METRICS[font];
  return Math.round(Math.max(0, m.ascent + m.descent - 1.164) * 0.6 * fontSize);
}

/** The geometry for one role, before fitting the text. */
export function textBox(role: TextRole, style: CaptionStyle, brandColor: string | null, size: Size = style.size): TextBox {
  const preset = presetFor(role, style, brandColor);
  const look = { font: style.font, background: style.background, uppercase: style.uppercase, highlightColor: style.highlight_color ?? DEFAULT_HIGHLIGHT };
  const placed = (b: TextBox): TextBox => {
    if (role !== "subtitle" || !style.caption_position) return b;
    const bottom = style.caption_position === "bottom";
    return { ...b, yFrac: CAPTION_Y[style.caption_position], centered: true, maxYFrac: bottom ? 0.95 : Math.max(b.maxYFrac, REELS_SAFE.bottom) };
  };
  if (preset === "classic") {
    // v3 geometry exactly (assembly.ts at c9f7410): captions 46 px at 80% down,
    // overlays 68 px at 16% down, end card 84 px at 52% down. The one change is
    // box opacity 0.5 -> 0.55 on overlays so text reaches 4.5:1 on any video.
    const c = colors(style, preset, brandColor, 0.55);
    const k = CLASSIC_SCALE[size];
    const sz = (px: number) => Math.round(px * k);
    if (role === "subtitle") return placed({ preset, ...look, fontSize: sz(46), ...c, boxBorder: 18, lineSpacing: 10 + fontSpacing(style.font, sz(46)), areaX: 0, areaW: FRAME.width, yFrac: 0.8, maxYFrac: 0.97, maxLines: 3 });
    if (role === "end_card") return { preset, ...look, fontSize: sz(84), ...c, boxBorder: 28, lineSpacing: 14 + fontSpacing(style.font, sz(84)), areaX: 0, areaW: FRAME.width, yFrac: 0.52, maxYFrac: 0.95, maxLines: 3 };
    return { preset, ...look, fontSize: sz(68), ...c, boxBorder: 28, lineSpacing: 14 + fontSpacing(style.font, sz(68)), areaX: 0, areaW: FRAME.width, yFrac: 0.16, maxYFrac: 0.6, maxLines: 3 };
  }
  // reels_safe, bold, minimal and brand all keep text inside the Reels safe area.
  const base = SAFE_SIZE[size] + (preset === "bold" ? 10 : 0) - (preset === "minimal" ? 6 : 0);
  const c = colors(style, preset, brandColor, preset === "bold" ? 0.75 : 0.6);
  const areaX = REELS_SAFE.left;
  const areaW = FRAME.width - REELS_SAFE.left - REELS_SAFE.right;
  const border = preset === "minimal" ? 10 : preset === "bold" ? 26 : 20;
  if (role === "end_card") {
    return { preset, ...look, fontSize: base + 12, ...c, boxBorder: border + 6, lineSpacing: 14 + fontSpacing(style.font, base + 12), areaX, areaW, yFrac: 0.4, maxYFrac: REELS_SAFE.bottom, maxLines: 3 };
  }
  // Subtitles sit low in the safe area; detail overlays follow the chosen position.
  const y = role === "subtitle" ? SAFE_Y.lower : SAFE_Y[style.position];
  return placed({ preset, ...look, fontSize: base, ...c, boxBorder: border, lineSpacing: Math.round(base * 0.22) + fontSpacing(style.font, base), areaX, areaW, yFrac: y, maxYFrac: REELS_SAFE.bottom, maxLines: 3 });
}

/** Width in px of a line of text in a font, from the font's own advance widths. */
export function textWidth(text: string, font: FontId, fontSize: number): number {
  const m = FONT_METRICS[font];
  let em = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    em += code >= 32 && code < 127 ? m.widths[code - 32] : m.avg;
  }
  return em * fontSize;
}

/** About how many characters fit on a line (used for rough limits; wrapping measures real widths). */
export function charsPerLine(box: Pick<TextBox, "fontSize" | "areaW" | "boxBorder"> & { font?: FontId }): number {
  return Math.max(8, Math.floor((box.areaW - 2 * box.boxBorder) / (box.fontSize * FONT_METRICS[box.font ?? "classic"].avg)));
}

export function wrapText(text: string, maxChars: number): string[] {
  const words = text.replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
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
  return lines;
}

/** Wraps by measured width, so every font fills the line without spilling over. */
export function wrapToWidth(text: string, maxPx: number, font: FontId, fontSize: number): string[] {
  const words = text.replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  const lines: string[] = [];
  let line = "";
  for (const w of words) {
    if (!line) line = w;
    else if (textWidth(`${line} ${w}`, font, fontSize) <= maxPx) line += " " + w;
    else {
      lines.push(line);
      line = w;
    }
  }
  if (line) lines.push(line);
  return lines;
}

const usableWidth = (box: TextBox) => box.areaW - 2 * box.boxBorder;
const styled = (text: string, box: Pick<TextBox, "uppercase">) => (box.uppercase ? text.toUpperCase() : text);

export function blockHeight(box: Pick<TextBox, "fontSize" | "lineSpacing" | "boxBorder">, lines: number): number {
  return lines * box.fontSize + (lines - 1) * box.lineSpacing + 2 * box.boxBorder;
}

export interface FittedText {
  box: TextBox;
  lines: string[];
  overflow: boolean;
}

/**
 * Fit rules (AM4-11): wrap by the chosen size, never more than 3 lines, stay
 * inside the safe area; on overflow drop one size step (and again if needed).
 * The words are never changed by styling (except ALL CAPS when chosen).
 */
export function fitText(text: string, role: TextRole, style: CaptionStyle, brandColor: string | null): FittedText {
  const measure = (box: TextBox): FittedText => {
    const lines = wrapToWidth(styled(text, box), usableWidth(box), box.font, box.fontSize);
    const h = blockHeight(box, lines.length) / FRAME.height;
    // A block placed by its centre: turn it into a top edge, kept on screen.
    let b: TextBox = box.centered ? { ...box, centered: false, yFrac: Math.min(Math.max(0.04, box.yFrac - h / 2), Math.max(0.04, box.maxYFrac - h)) } : box;
    // Keep the block inside the safe area: move it up if its bottom would cross the limit.
    if (b.yFrac + h > b.maxYFrac) b = { ...b, yFrac: Math.max(REELS_SAFE.top, b.maxYFrac - h) };
    const fits = lines.length <= b.maxLines && b.yFrac + h <= b.maxYFrac + 1e-9;
    return { box: b, lines, overflow: !fits };
  };
  const startIdx = SIZE_STEPS.indexOf(style.size);
  // Classic never shrinks below its v3 size unless the owner picked a smaller one.
  const classic = presetFor(role, style, brandColor) === "classic";
  const floor = classic ? Math.min(startIdx, SIZE_STEPS.indexOf("medium")) : 0;
  let last: FittedText | null = null;
  for (let i = startIdx; i >= floor; i--) {
    last = measure(textBox(role, style, brandColor, SIZE_STEPS[i]));
    if (!last.overflow) return last;
  }
  if (classic) return last!;
  // Below the smallest step, shrink in 4 px steps (never below 34 px) rather than exceed 3 lines.
  const base = textBox(role, style, brandColor, "small");
  for (let size = base.fontSize - 4; size >= 34 && last!.overflow; size -= 4) last = measure({ ...base, fontSize: size, lineSpacing: Math.round(size * 0.22) + fontSpacing(base.font, size) });
  return last!;
}

/**
 * Subtitles of a long line are split into pages of at most 3 lines, shown one
 * after another across the scene (timed by word count), instead of overflowing.
 */
export function subtitlePages(text: string, durationS: number, style: CaptionStyle, brandColor: string | null): { lines: string[]; startS: number; endS: number; box: TextBox }[] {
  const fit = fitText(text, "subtitle", style, brandColor);
  if (!fit.overflow) return [{ lines: fit.lines, startS: 0, endS: durationS, box: fit.box }];
  const all = fit.lines;
  const pages: string[][] = [];
  for (let i = 0; i < all.length; i += fit.box.maxLines) pages.push(all.slice(i, i + fit.box.maxLines));
  // Each page is placed on its own, from the same requested spot.
  const unplaced = textBox("subtitle", style, brandColor);
  const words = pages.map((p) => p.join(" ").split(/\s+/).length);
  const total = words.reduce((a, b) => a + b, 0);
  let t = 0;
  return pages.map((lines, i) => {
    const len = (words[i] / total) * durationS;
    const h = blockHeight(fit.box, lines.length) / FRAME.height;
    const y = unplaced.centered ? Math.min(Math.max(0.04, unplaced.yFrac - h / 2), Math.max(0.04, fit.box.maxYFrac - h)) : fit.box.yFrac;
    const page = { lines, startS: Math.round(t * 100) / 100, endS: Math.round((t + len) * 100) / 100, box: { ...fit.box, yFrac: y } };
    t += len;
    return page;
  });
}

export const MIN_CONTRAST = 4.5;
