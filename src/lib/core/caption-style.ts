// Every number that controls on-screen text appearance (PRD v4 AM4-11). Both
// assembly paths (FFmpeg textFilters and Shotstack) read the geometry from
// here, so they can no longer drift. Presets are fixed combinations, not
// free-form fonts or sizes, which keeps every combination testable.

export const TEXT_MODES = ["details_only", "captions"] as const;
export type TextMode = (typeof TEXT_MODES)[number];
export const PRESETS = ["classic", "reels_safe", "bold", "minimal", "brand"] as const;
export type Preset = (typeof PRESETS)[number];
export const POSITIONS = ["lower", "middle", "upper"] as const;
export type Position = (typeof POSITIONS)[number];
export const SIZES = ["small", "medium", "large"] as const;
export type Size = (typeof SIZES)[number];
export const COLORS = ["light_on_dark", "dark_on_light", "brand"] as const;
export type ColorChoice = (typeof COLORS)[number];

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
  position: Position;
  size: Size;
  color: ColorChoice;
}

export const DEFAULT_CAPTION_STYLE: CaptionStyle = {
  text_mode: "details_only",
  details: { offer: true, address: true, hours: true, cta: true },
  preset: null,
  position: "middle",
  size: "medium",
  color: "light_on_dark",
};

const pick = <T extends string>(v: unknown, allowed: readonly T[], fallback: T): T => (allowed.includes(v as T) ? (v as T) : fallback);

export function normalizeCaptionStyle(raw: unknown): CaptionStyle {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const d = (r.details && typeof r.details === "object" ? r.details : {}) as Record<string, unknown>;
  const flag = (k: keyof EnabledDetails) => (typeof d[k] === "boolean" ? (d[k] as boolean) : true);
  return {
    text_mode: pick(r.text_mode, TEXT_MODES, "details_only"),
    details: { offer: flag("offer"), address: flag("address"), hours: flag("hours"), cta: flag("cta") },
    preset: r.preset == null || r.preset === "" ? null : pick(r.preset, PRESETS, "reels_safe"),
    position: pick(r.position, POSITIONS, "middle"),
    size: pick(r.size, SIZES, "medium"),
    color: pick(r.color, COLORS, "light_on_dark"),
  };
}

export type TextRole = "subtitle" | "overlay" | "end_card";

export interface TextBox {
  preset: Preset;
  fontSize: number;
  fontColor: string; // #rrggbb
  boxColor: string; // #rrggbb
  boxOpacity: number; // 0..1
  boxBorder: number; // padding in px
  lineSpacing: number;
  /** Left edge and width of the area the text is centred in. */
  areaX: number;
  areaW: number;
  /** Top of the text block as a fraction of the 1920 px height. */
  yFrac: number;
  /** The block must end above this fraction of the height (the safe area). */
  maxYFrac: number;
  maxLines: number;
}

export const FRAME = { width: 1080, height: 1920 } as const;

/**
 * Instagram Reels covers roughly the top 220 px (header), the bottom 35 percent
 * (caption, username, audio) and a 150 px strip on the right (buttons). This
 * is our reading of Instagram's safe-zone guidance; re-verify it (Q11).
 */
export const REELS_SAFE = { top: 0.12, bottom: 0.65, left: 60, right: 150 } as const;

const SIZE_STEPS: Size[] = ["small", "medium", "large"];
const SAFE_SIZE: Record<Size, number> = { small: 46, medium: 56, large: 68 };
const SAFE_Y: Record<Position, number> = { upper: 0.15, middle: 0.38, lower: 0.52 };

/** Text is white or near-black on its box; the brand preset picks by luminance. */
const WHITE = "#ffffff";
const INK = "#111111";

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
export function effectiveBoxColor(box: TextBox): string {
  const rgb = hexToRgb(box.boxColor) ?? [0, 0, 0];
  const behind = relativeLuminance(box.boxColor) < 0.5 ? 255 : 0;
  return toHex(rgb.map((c) => box.boxOpacity * c + (1 - box.boxOpacity) * behind) as [number, number, number]);
}

export function textContrast(box: TextBox): number {
  return contrastRatio(box.fontColor, effectiveBoxColor(box));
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
  if (preset === "brand" || (style.color === "brand" && brand)) {
    // An opaque brand box with pure white or pure black text: whichever contrasts
    // more always reaches at least 4.58:1, whatever the brand colour.
    const box = brand ?? "#000000";
    const text = contrastRatio(WHITE, box) >= contrastRatio("#000000", box) ? WHITE : "#000000";
    return { fontColor: text, boxColor: box, boxOpacity: 1 };
  }
  if (style.color === "dark_on_light") return { fontColor: INK, boxColor: "#ffffff", boxOpacity: 0.85 };
  return { fontColor: WHITE, boxColor: "#000000", boxOpacity: defaultOpacity };
}

/** The geometry for one role, before fitting the text. */
export function textBox(role: TextRole, style: CaptionStyle, brandColor: string | null, size: Size = style.size): TextBox {
  const preset = presetFor(role, style, brandColor);
  if (preset === "classic") {
    // v3 geometry exactly (assembly.ts at c9f7410): captions 46 px at 80% down,
    // overlays 68 px at 16% down, end card 84 px at 52% down. The one change is
    // box opacity 0.5 -> 0.55 on overlays so text reaches 4.5:1 on any video.
    const c = colors(style, preset, brandColor, 0.55);
    if (role === "subtitle") return { preset, fontSize: 46, ...c, boxBorder: 18, lineSpacing: 10, areaX: 0, areaW: FRAME.width, yFrac: 0.8, maxYFrac: 0.97, maxLines: 3 };
    if (role === "end_card") return { preset, fontSize: 84, ...c, boxBorder: 28, lineSpacing: 14, areaX: 0, areaW: FRAME.width, yFrac: 0.52, maxYFrac: 0.95, maxLines: 3 };
    return { preset, fontSize: 68, ...c, boxBorder: 28, lineSpacing: 14, areaX: 0, areaW: FRAME.width, yFrac: 0.16, maxYFrac: 0.6, maxLines: 3 };
  }
  // reels_safe, bold, minimal and brand all keep text inside the Reels safe area.
  const base = SAFE_SIZE[size] + (preset === "bold" ? 10 : 0) - (preset === "minimal" ? 6 : 0);
  const c = colors(style, preset, brandColor, preset === "bold" ? 0.75 : 0.6);
  const areaX = REELS_SAFE.left;
  const areaW = FRAME.width - REELS_SAFE.left - REELS_SAFE.right;
  const border = preset === "minimal" ? 10 : preset === "bold" ? 26 : 20;
  if (role === "end_card") {
    return { preset, fontSize: base + 12, ...c, boxBorder: border + 6, lineSpacing: 14, areaX, areaW, yFrac: 0.4, maxYFrac: REELS_SAFE.bottom, maxLines: 3 };
  }
  // Subtitles sit low in the safe area; detail overlays follow the chosen position.
  const y = role === "subtitle" ? SAFE_Y.lower : SAFE_Y[style.position];
  return { preset, fontSize: base, ...c, boxBorder: border, lineSpacing: Math.round(base * 0.22), areaX, areaW, yFrac: y, maxYFrac: REELS_SAFE.bottom, maxLines: 3 };
}

/** DejaVu Sans Bold averages about 0.6 em per character. */
export function charsPerLine(box: Pick<TextBox, "fontSize" | "areaW" | "boxBorder">): number {
  return Math.max(8, Math.floor((box.areaW - 2 * box.boxBorder) / (box.fontSize * 0.6)));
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

export function blockHeight(box: TextBox, lines: number): number {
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
 * The words are never changed by styling.
 */
export function fitText(text: string, role: TextRole, style: CaptionStyle, brandColor: string | null): FittedText {
  const measure = (box: TextBox): FittedText => {
    const lines = wrapText(text, charsPerLine(box));
    // Keep the block inside the safe area: move it up if its bottom would cross the limit.
    const h = blockHeight(box, lines.length) / FRAME.height;
    const placed = box.yFrac + h > box.maxYFrac ? { ...box, yFrac: Math.max(REELS_SAFE.top, box.maxYFrac - h) } : box;
    const fits = lines.length <= placed.maxLines && placed.yFrac + h <= placed.maxYFrac + 1e-9;
    return { box: placed, lines, overflow: !fits };
  };
  const startIdx = SIZE_STEPS.indexOf(style.size);
  let last: FittedText | null = null;
  for (let i = startIdx; i >= 0; i--) {
    last = measure(textBox(role, style, brandColor, SIZE_STEPS[i]));
    if (!last.overflow) return last;
    if (last.box.preset === "classic") return last; // classic has one fixed size per role
  }
  // Below the smallest step, shrink in 4 px steps (never below 34 px) rather than exceed 3 lines.
  const base = textBox(role, style, brandColor, "small");
  for (let size = base.fontSize - 4; size >= 34 && last!.overflow; size -= 4) last = measure({ ...base, fontSize: size, lineSpacing: Math.round(size * 0.22) });
  return last!;
}

/**
 * Subtitles of a long line are split into pages of at most 3 lines, shown one
 * after another across the scene (timed by word count), instead of overflowing.
 */
export function subtitlePages(text: string, durationS: number, style: CaptionStyle, brandColor: string | null): { lines: string[]; startS: number; endS: number; box: TextBox }[] {
  const fit = fitText(text, "subtitle", style, brandColor);
  if (!fit.overflow) return [{ lines: fit.lines, startS: 0, endS: durationS, box: fit.box }];
  const all = wrapText(text, charsPerLine(fit.box));
  const pages: string[][] = [];
  for (let i = 0; i < all.length; i += fit.box.maxLines) pages.push(all.slice(i, i + fit.box.maxLines));
  const words = pages.map((p) => p.join(" ").split(/\s+/).length);
  const total = words.reduce((a, b) => a + b, 0);
  let t = 0;
  return pages.map((lines, i) => {
    const len = (words[i] / total) * durationS;
    const page = { lines, startS: Math.round(t * 100) / 100, endS: Math.round((t + len) * 100) / 100, box: fit.box };
    t += len;
    return page;
  });
}

export const MIN_CONTRAST = 4.5;
