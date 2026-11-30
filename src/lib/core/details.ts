// On-screen business details in details_only mode (PRD v4 AM4-11).
// The storyboard tags each overlay with a detail_kind; code verifies the tag
// against the sources and corrects it. Only verified, enabled details are
// drawn, and the text drawn is the verified source text, not the model's wording.
import type { EnabledDetails } from "./caption-style";
import { extractFacts, priceToCents } from "./facts";
import { LIMITS, type DetailKind } from "./vocab";

export interface DetailSources {
  /** The active promotion the video is about, if any. */
  offer: { text: string; price: string } | null;
  services: { name: string; price: string }[];
  address: string;
  /** Profile hours (Q17) or, until filled, the promotion's valid days. */
  hours: string;
  promotionDays: string[];
  cta: string;
}

export interface DetailScene {
  scene_order: number;
  role: string;
  treatment: string;
  duration_s: number;
  on_screen_text: string;
  detail_kind: DetailKind | string | null;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9$%]+/g, " ").replace(/\s+/g, " ").trim();

function moneyFacts(text: string) {
  return extractFacts(text).filter((f) => f.kind === "price" || f.kind === "percent");
}

/** Short form of an address: the street part before the first comma. */
export function shortAddress(address: string): string {
  return address.split(",")[0].trim();
}

const DAY_SHORT: Record<string, string> = { monday: "Mon", tuesday: "Tue", wednesday: "Wed", thursday: "Thu", friday: "Fri", saturday: "Sat", sunday: "Sun" };

export function daysText(days: string[]): string {
  if (!days.length) return "";
  if (days.length === 1) return `${days[0][0].toUpperCase()}${days[0].slice(1)}s`;
  return days.map((d) => DAY_SHORT[d] ?? d).join(" · ");
}

export function offerText(src: DetailSources): string | null {
  if (!src.offer) return null;
  const price = src.offer.price ? `$${src.offer.price}` : "";
  const hasPrice = price && moneyFacts(src.offer.text).some((f) => f.kind === "price");
  return (hasPrice || !price ? src.offer.text : `${src.offer.text} · ${price}`).slice(0, LIMITS.overlayMaxChars);
}

export function hoursText(src: DetailSources): string {
  return (src.hours || daysText(src.promotionDays)).slice(0, LIMITS.overlayMaxChars);
}

/**
 * Checks a drafted tag against the sources. Returns the verified kind and the
 * text to draw, or kind "none" when the tag does not hold.
 */
export function verifyDetail(kind: string | null | undefined, overlay: string, src: DetailSources): { kind: DetailKind; text: string | null } {
  const text = overlay.trim();
  if (!text) return { kind: "none", text: null };
  if (kind === "offer") {
    // An offer overlay must contain the promotion's price or percent, or a listed service price.
    const facts = moneyFacts(text);
    if (src.offer) {
      const offerFacts = moneyFacts(`${src.offer.text} ${src.offer.price ? `$${src.offer.price}` : ""}`);
      if (facts.some((f) => offerFacts.some((o) => o.kind === f.kind && o.value === f.value))) return { kind: "offer", text: offerText(src) };
    }
    for (const s of src.services) {
      const cents = priceToCents(s.price);
      if (cents && facts.some((f) => f.kind === "price" && f.value === cents)) return { kind: "offer", text: `${s.name} · $${s.price}`.slice(0, LIMITS.overlayMaxChars) };
    }
    return { kind: "none", text: null };
  }
  if (kind === "address") {
    const a = norm(src.address);
    const t = norm(text);
    if (a && t.length >= 4 && (a.includes(t) || t.includes(norm(shortAddress(src.address))))) return { kind: "address", text: src.address.slice(0, LIMITS.overlayMaxChars) };
    return { kind: "none", text: null };
  }
  if (kind === "hours") {
    const t = norm(text);
    if (src.hours && norm(src.hours).includes(t) && t.length >= 3) return { kind: "hours", text: hoursText(src) };
    const days = extractFacts(text).filter((f) => f.kind === "weekday").map((f) => f.value);
    if (days.length && days.every((d) => src.promotionDays.includes(d))) return { kind: "hours", text: hoursText(src) };
    return { kind: "none", text: null };
  }
  if (kind === "cta") {
    const c = norm(src.cta);
    const t = norm(text);
    if (c && t && (c === t || c.includes(t) || t.includes(c))) return { kind: "cta", text: src.cta.slice(0, LIMITS.overlayMaxChars) };
    return { kind: "none", text: null };
  }
  return { kind: "none", text: null };
}

export interface DrawnDetail {
  scene_order: number;
  kinds: DetailKind[];
  /** One overlay per scene; the end card stacks its details into one block. */
  text: string;
}

/**
 * What details_only mode draws, computed at assembly time from stored scene
 * data, so switching modes needs no new storyboard version and no re-render.
 * - The hook shows the offer when a promotion exists (muted viewers see it).
 * - The end card shows every enabled detail that has a source.
 * - At most 3 detail overlays per video, each on screen for at least 2 s.
 */
export function detailsToDraw(scenes: DetailScene[], src: DetailSources, enabled: EnabledDetails): DrawnDetail[] {
  const out: DrawnDetail[] = [];
  const sorted = [...scenes].sort((a, b) => a.scene_order - b.scene_order);
  const last = sorted[sorted.length - 1];
  const offer = offerText(src);
  for (const s of sorted) {
    if (s === last && s.treatment === "end_card") continue;
    let v = verifyDetail(s.detail_kind, s.on_screen_text, src);
    if (s.role === "hook" && enabled.offer && offer) v = { kind: "offer", text: offer };
    if (v.kind === "none" || !v.text || !enabled[v.kind as keyof EnabledDetails]) continue;
    // The hook's offer is always drawn; other overlays need 2 s on screen.
    if (s.role !== "hook" && Number(s.duration_s) < LIMITS.minDetailOverlaySeconds) continue;
    out.push({ scene_order: s.scene_order, kinds: [v.kind], text: v.text });
  }
  if (last && last.treatment === "end_card") {
    const kinds: DetailKind[] = [];
    const lines: string[] = [];
    if (enabled.cta && src.cta) {
      kinds.push("cta");
      lines.push(src.cta);
    }
    if (enabled.address && src.address) {
      kinds.push("address");
      lines.push(shortAddress(src.address));
    }
    const hours = hoursText(src);
    if (enabled.hours && hours) {
      kinds.push("hours");
      lines.push(hours);
    }
    if (lines.length) out.push({ scene_order: last.scene_order, kinds, text: lines.join("\n") });
  }
  // Keep the hook and the end card; drop middle overlays beyond the cap.
  while (out.length > LIMITS.maxDetailOverlays) {
    const idx = out.findIndex((d, i) => i > 0 && d.scene_order !== last?.scene_order);
    out.splice(idx === -1 ? 1 : idx, 1);
  }
  return out;
}
