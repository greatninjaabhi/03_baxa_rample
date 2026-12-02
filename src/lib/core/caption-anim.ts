// Caption animation, compiled into simple timed pieces of text. The FFmpeg
// renderer, Shotstack and the live preview all draw these same pieces, so what
// owners see in the preview is what the video shows.
import { FRAME, karaokeColor, textWidth, type Animation, type FontId, type TextBox, type TextRole } from "./caption-style";

export interface TextPiece {
  text: string;
  font: FontId;
  fontSize: number;
  color: string;
  /** Text opacity: 0 draws only the background (a box behind text drawn by other pieces). */
  textOpacity: number;
  /** Left edge in px, or centred within [areaX, areaX + areaW]. */
  left: number | null;
  areaX: number;
  areaW: number;
  /** Top of the text in px. */
  y: number;
  /** Several lines in one piece (one box around them all). */
  lines: string[];
  lineSpacing: number;
  startS: number;
  endS: number;
  box: { color: string; opacity: number; border: number } | null;
  outline: { width: number; color: string } | null;
  shadow: { offset: number; color: string; opacity: number } | null;
  fx: Fx;
}

export interface Fx {
  fadeIn: number;
  fadeOut: number;
  /** Starts this many px lower and slides up into place. */
  slide: number;
  /** Grows from small with a little overshoot, around this vertical centre (px). */
  popCenterY: number | null;
}

const NO_FX: Fx = { fadeIn: 0, fadeOut: 0, slide: 0, popCenterY: null };
export const SLIDE_S = 0.3;
export const POP_S = 0.28;

export interface Block {
  lines: string[];
  box: TextBox;
  startS: number;
  endS: number;
  role: TextRole;
}

/** The animation a role actually uses: word-timed effects belong to spoken subtitles. */
export function animationFor(role: TextRole, chosen: Animation): Animation {
  if (role === "end_card") return chosen === "none" ? "none" : "fade";
  if (role === "overlay" && (chosen === "karaoke" || chosen === "one_word")) return "pop";
  return chosen;
}

const r2 = (x: number) => Math.round(x * 1000) / 1000;

/** When each word starts, spread over the window by length (the voice speaks at a steady pace). */
function wordTimes(words: string[], from: number, to: number): number[] {
  const weights = words.map((w) => w.length + 1);
  const total = weights.reduce((a, b) => a + b, 0) || 1;
  let acc = 0;
  return words.map((_, i) => {
    const t = from + ((to - from) * acc) / total;
    acc += weights[i];
    return r2(t);
  });
}

function decoration(b: TextBox, perLine: boolean): Pick<TextPiece, "box" | "outline" | "shadow"> {
  const fs = b.fontSize;
  switch (b.background) {
    case "box":
      return { box: { color: b.boxColor, opacity: b.boxOpacity, border: b.boxBorder }, outline: null, shadow: null };
    case "highlight":
      return { box: { color: b.boxColor, opacity: b.boxOpacity, border: perLine ? highlightPad(b) : b.boxBorder }, outline: null, shadow: null };
    case "outline":
      return { box: null, outline: { width: Math.max(2, Math.round(fs * 0.075)), color: b.boxColor }, shadow: null };
    case "shadow":
      return { box: null, outline: null, shadow: { offset: Math.max(2, Math.round(fs * 0.06)), color: "#000000", opacity: 0.75 } };
    default:
      return { box: null, outline: null, shadow: null };
  }
}

/** Highlight bars: each line gets its own bar, sized so neighbouring bars just touch. */
function highlightPad(b: TextBox): number {
  return Math.max(8, Math.round(b.fontSize * 0.16));
}

/** Vertical layout of a block's lines (top of each line, in px). */
function lineTops(b: TextBox, n: number): { tops: number[]; pitch: number; centerY: number } {
  const top = b.yFrac * FRAME.height;
  const pitch = b.background === "highlight" ? b.fontSize + 2 * highlightPad(b) : b.fontSize + b.lineSpacing;
  const tops = Array.from({ length: n }, (_, i) => Math.round(top + i * pitch));
  const centerY = top + ((n - 1) * pitch + b.fontSize) / 2;
  return { tops, pitch, centerY };
}

/** Lines padded with leading spaces so they look centred inside one shared box. */
function centredLines(lines: string[], b: TextBox): string[] {
  const widths = lines.map((l) => textWidth(l, b.font, b.fontSize));
  const max = Math.max(...widths);
  const space = textWidth(" ", b.font, b.fontSize) || b.fontSize * 0.3;
  return lines.map((l, i) => " ".repeat(Math.max(0, Math.round((max - widths[i]) / 2 / space))) + l);
}

/**
 * Turns one block of text into the pieces to draw. Everything is on video time.
 */
export function compileBlock(block: Block, chosen: Animation): TextPiece[] {
  const b = block.box;
  const anim = animationFor(block.role, chosen);
  const { startS: a, endS: z } = block;
  const lines = block.lines;
  if (!lines.length || z <= a) return [];
  const { tops, centerY } = lineTops(b, lines.length);
  const base = { font: b.font, fontSize: b.fontSize, color: b.fontColor, textOpacity: 1, areaX: b.areaX, areaW: b.areaW, lineSpacing: b.lineSpacing };
  const fx: Fx =
    anim === "fade" ? { ...NO_FX, fadeIn: 0.25, fadeOut: 0.2 }
    : anim === "slide" ? { ...NO_FX, fadeIn: 0.2, slide: 48 }
    : anim === "pop" ? { ...NO_FX, fadeIn: 0.1, popCenterY: centerY }
    : NO_FX;
  const leftOf = (line: string) => Math.round(b.areaX + (b.areaW - textWidth(line, b.font, b.fontSize)) / 2);
  const pieces: TextPiece[] = [];

  // A shared box behind every line (the "Box" background drawn as one block).
  const sharedBox = b.background === "box";
  const reveal = anim === "typewriter" || anim === "word_by_word" || anim === "karaoke";

  if (anim === "one_word") {
    // A few big words at a time, centred where the block would be.
    const words = lines.join(" ").split(/\s+/).filter(Boolean);
    const chunks: string[] = [];
    let cur = "";
    for (const w of words) {
      const next = cur ? `${cur} ${w}` : w;
      if (cur && (next.length > 14 || next.split(" ").length > 3)) {
        chunks.push(cur);
        cur = w;
      } else cur = next;
    }
    if (cur) chunks.push(cur);
    const times = wordTimes(chunks, a, z);
    const maxW = b.areaW - 2 * b.boxBorder;
    chunks.forEach((c, i) => {
      let size = Math.round(b.fontSize * 1.35);
      while (size > 30 && textWidth(c, b.font, size) > maxW) size -= 4;
      const end = i + 1 < chunks.length ? times[i + 1] : z;
      const y = Math.round(centerY - size / 2);
      pieces.push({ ...base, fontSize: size, text: c, lines: [c], left: null, y, startS: times[i], endS: end, ...decoration({ ...b, fontSize: size }, true), fx: { ...NO_FX, fadeIn: 0.06, popCenterY: centerY } });
    });
    return pieces;
  }

  if (!reveal) {
    if (sharedBox) {
      const padded = centredLines(lines, b);
      return [{ ...base, text: padded.join("\n"), lines: padded, left: null, y: tops[0], startS: a, endS: z, ...decoration(b, false), fx }];
    }
    lines.forEach((l, i) => pieces.push({ ...base, text: l, lines: [l], left: null, y: tops[i], startS: a, endS: z, ...decoration(b, true), fx }));
    return pieces;
  }

  // Reveals: words or letters appear over time at fixed places, so every piece is left-aligned.
  if (sharedBox) {
    // The box appears at once with no text; the words are drawn on top of it.
    const padded = centredLines(lines, b);
    pieces.push({ ...base, textOpacity: 0, text: padded.join("\n"), lines: padded, left: null, y: tops[0], startS: a, endS: z, ...decoration(b, false), fx: NO_FX });
  }
  const own = sharedBox ? { box: null, outline: null, shadow: null } : null;
  const decorate = (perLine: boolean) => own ?? decoration(b, perLine);
  // Subtitles reveal across the whole time they show; headlines reveal quickly at the start.
  const span = block.role === "subtitle" ? z - a : Math.min(1.5, (z - a) * 0.5);
  if (anim === "typewriter") {
    const total = lines.reduce((t, l) => t + l.length, 0) || 1;
    const steps = Math.min(28, total);
    const per = Math.ceil(total / steps);
    let shown = 0;
    lines.forEach((l, i) => {
      const left = leftOf(l);
      // Prefix n appears when its first new letter is typed and stays until the next step.
      for (let prev = 0; prev < l.length; prev += per) {
        const n = Math.min(prev + per, l.length);
        const t0 = r2(a + (span * (shown + prev)) / total);
        const t1 = n >= l.length ? z : r2(a + (span * (shown + n)) / total);
        if (t1 > t0 && l.slice(0, n).trim()) pieces.push({ ...base, text: l.slice(0, n), lines: [l.slice(0, n)], left, y: tops[i], startS: t0, endS: t1, ...decorate(true), fx: NO_FX });
      }
      shown += l.length;
    });
    return pieces;
  }
  const allWords = lines.flatMap((l) => l.split(" ").filter(Boolean));
  const times = wordTimes(allWords, a, a + span);
  let k = 0;
  lines.forEach((l, i) => {
    const words = l.split(" ").filter(Boolean);
    const left = leftOf(l);
    if (anim === "karaoke") {
      // The whole line in the text color, then the spoken part repainted in the highlight color.
      pieces.push({ ...base, text: l, lines: [l], left, y: tops[i], startS: a, endS: z, ...decorate(true), fx: NO_FX });
      words.forEach((_, j) => {
        const prefix = words.slice(0, j + 1).join(" ");
        const t0 = times[k + j];
        const t1 = j + 1 < words.length ? times[k + j + 1] : z;
        if (t1 > t0) pieces.push({ ...base, color: karaokeColor(b), text: prefix, lines: [prefix], left, y: tops[i], startS: t0, endS: t1, box: null, outline: own ? null : decoration(b, true).outline, shadow: null, fx: NO_FX });
      });
    } else {
      words.forEach((_, j) => {
        const prefix = words.slice(0, j + 1).join(" ");
        const t0 = times[k + j];
        const t1 = j + 1 < words.length ? times[k + j + 1] : z;
        if (t1 > t0) pieces.push({ ...base, text: prefix, lines: [prefix], left, y: tops[i], startS: t0, endS: t1, ...decorate(true), fx: { ...NO_FX, fadeIn: 0.08 } });
      });
    }
    k += words.length;
  });
  return pieces;
}

/** Pop size over time: grows from 70% to 108%, then settles at 100%. */
export function popScale(t: number): number {
  if (t <= 0) return 0.7;
  if (t < POP_S * 0.6) return 0.7 + (0.38 * t) / (POP_S * 0.6);
  if (t < POP_S) return 1.08 - (0.08 * (t - POP_S * 0.6)) / (POP_S * 0.4);
  return 1;
}

/** How a piece looks at time t (seconds of video): for the live preview. FFmpeg uses the same math as expressions. */
export function pieceAt(p: TextPiece, t: number): { visible: boolean; alpha: number; dy: number; scale: number } {
  if (t < p.startS || t >= p.endS) return { visible: false, alpha: 0, dy: 0, scale: 1 };
  const since = t - p.startS;
  const left = p.endS - t;
  let alpha = 1;
  if (p.fx.fadeIn > 0) alpha = Math.min(alpha, since / p.fx.fadeIn);
  if (p.fx.fadeOut > 0) alpha = Math.min(alpha, left / p.fx.fadeOut);
  const dy = p.fx.slide ? p.fx.slide * (1 - Math.min(1, since / SLIDE_S)) ** 2 : 0;
  const scale = p.fx.popCenterY != null ? popScale(since) : 1;
  return { visible: true, alpha: Math.max(0, Math.min(1, alpha)), dy, scale };
}
