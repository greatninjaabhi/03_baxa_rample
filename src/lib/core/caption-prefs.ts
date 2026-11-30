// Owner preferences for the Instagram post caption (PRD v4 AM4-12).
// Passed to Claude as tagged data, then enforced here in code.
import { LIMITS } from "./vocab";

export const CAPTION_LENGTHS = { short: 125, medium: 300, long: 600 } as const;
export type CaptionLength = keyof typeof CAPTION_LENGTHS;
export const EMOJI_LEVELS = ["none", "few", "many"] as const;
export type EmojiLevel = (typeof EMOJI_LEVELS)[number];

export interface CaptionPrefs {
  length: CaptionLength;
  emoji: EmojiLevel;
  /** Empty: inherit the profile tone. */
  tone: string;
  signature: string;
  always_hashtags: string[];
  banned: string[];
}

export const DEFAULT_CAPTION_PREFS: CaptionPrefs = { length: "medium", emoji: "few", tone: "", signature: "", always_hashtags: [], banned: [] };

export function normalizeHashtag(h: string): string | null {
  const t = h.trim().replace(/^#+/, "").replace(/[^\p{L}\p{N}_]/gu, "");
  return t ? `#${t}` : null;
}

export function normalizeCaptionPrefs(raw: unknown): CaptionPrefs {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const list = (v: unknown) => (Array.isArray(v) ? v.map(String) : typeof v === "string" ? v.split(/[\n,]+/) : []).map((x) => x.trim()).filter(Boolean);
  return {
    length: (Object.keys(CAPTION_LENGTHS) as CaptionLength[]).includes(r.length as CaptionLength) ? (r.length as CaptionLength) : "medium",
    emoji: EMOJI_LEVELS.includes(r.emoji as EmojiLevel) ? (r.emoji as EmojiLevel) : "few",
    tone: String(r.tone ?? "").slice(0, 80),
    signature: String(r.signature ?? "").trim().slice(0, 120),
    always_hashtags: [...new Set(list(r.always_hashtags).flatMap((x) => x.split(/\s+/)).map(normalizeHashtag).filter((x): x is string => Boolean(x)))].slice(0, LIMITS.maxAlwaysHashtags),
    banned: list(r.banned).map((x) => x.slice(0, 60)).slice(0, 30),
  };
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Banned words and phrases found in the text (case-insensitive, whole words). */
export function findBanned(text: string, banned: string[]): string[] {
  return banned.filter((b) => b.trim() && new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(b.trim())}($|[^\\p{L}\\p{N}])`, "iu").test(text));
}

/**
 * Deterministic enforcement: the signature line is appended exactly once (not
 * trusted to the model), always-include hashtags are merged in first, and the
 * total is capped (15 by default; Instagram's own limit is higher).
 */
export function applyCaptionPrefs(caption: string, hashtags: string[], prefs: CaptionPrefs, cap: number = LIMITS.maxHashtags): { caption: string; hashtags: string[] } {
  let body = caption.trim();
  const sig = prefs.signature.trim();
  if (sig) {
    body = body.split(sig).join("").replace(/\n{3,}/g, "\n\n").trim();
    body = body ? `${body}\n\n${sig}` : sig;
  }
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const h of [...prefs.always_hashtags, ...hashtags]) {
    const n = normalizeHashtag(h);
    if (!n || seen.has(n.toLowerCase())) continue;
    seen.add(n.toLowerCase());
    tags.push(n);
  }
  const room = LIMITS.captionMaxChars - (tags.length ? tags.slice(0, cap).join(" ").length + 2 : 0);
  return { caption: body.slice(0, Math.max(0, room)), hashtags: tags.slice(0, cap) };
}

/** The caption final check (publish.ts) rules: the 2,200 character limit and the banned list. */
export function captionRuleFailures(caption: string, hashtags: string[], prefs: CaptionPrefs): string[] {
  const failures: string[] = [];
  const full = `${caption}${hashtags.length ? `\n\n${hashtags.join(" ")}` : ""}`;
  if (full.length > LIMITS.captionMaxChars) failures.push(`length: the caption is ${full.length} characters; Instagram allows ${LIMITS.captionMaxChars}`);
  const hits = findBanned(full, prefs.banned);
  if (hits.length) failures.push(`banned: the caption uses ${hits.map((h) => `"${h}"`).join(", ")}, which you asked never to use`);
  return failures;
}

/** The plain caption used when the model's caption keeps breaking a rule (like v3's fallback). */
export function fallbackCaption(businessName: string, cta: string): string {
  return `${businessName ? `${businessName}. ` : ""}${cta}`.trim();
}
