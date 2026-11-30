// Idea types, rotation, candidate scoring and tie-break (PRD v4 AM4-16, AM4-17).
// Claude proposes candidates; code checks the prerequisites, scores every
// candidate from 0 to 100, and Claude only breaks close ties.
import type { CalendarCandidate } from "./calendar";
import { closureNear, describeWindow } from "./calendar";
import { extractFacts } from "./facts";
import { normalizeHook } from "./automation-rules";
import { CONCEPT_TYPES, LIMITS, VISIT_INVITING_TYPES, type ConceptType } from "./vocab";

/** Every weight lives here (all proposals, Q22). They sum to 100. */
export const SCORE_WEIGHTS = { rotation: 30, timing: 25, photo: 20, feedback: 10, facts: 10, hook: 5 } as const;
/** Points removed from a visit-inviting concept whose post lands in or just before a closure. */
export const CLOSURE_PENALTY = 15;

export interface PrereqContext {
  hasPromotion: boolean;
  hasServices: boolean;
  hasBookingLink: boolean;
  hasAddress: boolean;
  calendar: CalendarCandidate[];
  /** Eligible photo areas, and eligible team photos that carry consent. */
  photoAreas: string[];
  teamPhotosWithConsent: number;
}

/** Prerequisites are checked in code, so Claude is only offered types that can work now. */
export function typePrerequisite(type: ConceptType, c: PrereqContext): string | null {
  const has = (...areas: string[]) => c.photoAreas.some((a) => areas.includes(a));
  switch (type) {
    case "offer":
      return c.hasPromotion ? null : "needs an active promotion";
    case "service_showcase":
      return c.hasServices ? null : "needs a listed service";
    case "booking_reminder":
      return c.hasBookingLink ? null : "needs a booking link";
    case "seasonal":
      return c.calendar.some((i) => i.source === "builtin" || i.kind === "owner_holiday") ? null : "needs a holiday or season inside its window";
    case "event":
      return c.calendar.some((i) => i.source === "owner" && i.kind === "event") ? null : "needs an owner calendar event inside its window";
    case "team_intro":
      return c.teamPhotosWithConsent > 0 ? null : "needs eligible team photos with consent";
    case "process":
      return has("workstation", "wash_station", "finished_work") ? null : "needs workstation, wash station or finished-work photos";
    case "location_spotlight":
      return c.hasAddress && has("storefront", "sign", "interior_wide") ? null : "needs an address and a storefront, sign or wide interior photo";
    default:
      return null;
  }
}

export function eligibleTypes(c: PrereqContext): ConceptType[] {
  return CONCEPT_TYPES.filter((t) => typePrerequisite(t, c) === null);
}

/** K: the number of eligible types minus 1, at most 6. */
export function rotationWindow(eligibleCount: number): number {
  return Math.max(1, Math.min(6, eligibleCount - 1));
}

/**
 * 1 for a type not used among the last K automatic videos; otherwise a
 * penalty that is larger the more recent the use (0 for the latest video).
 */
export function rotationFreshness(type: string, recentTypes: string[], k: number): number {
  const idx = recentTypes.slice(0, k).indexOf(type);
  if (idx === -1) return 1;
  return idx / k;
}

/** The primary photo is not one of the last min(3, eligible photos - 1) primary photos (counted in videos). */
export function primaryPhotoBlocked(primary: string | null, recentPrimaries: string[], eligiblePhotoCount: number): boolean {
  if (!primary) return false;
  const n = Math.max(0, Math.min(3, eligiblePhotoCount - 1));
  return recentPrimaries.slice(0, n).includes(primary);
}

function tokens(s: string): Set<string> {
  return new Set(normalizeHook(s).split(" ").filter((w) => w.length > 2));
}

/** Highest Jaccard token overlap with the last 10 hooks (0 = completely new). */
export function hookOverlap(hook: string, recentHooks: string[]): number {
  const a = tokens(hook);
  let max = 0;
  for (const h of recentHooks.slice(0, 10)) {
    const b = tokens(h);
    const inter = [...a].filter((x) => b.has(x)).length;
    const union = new Set([...a, ...b]).size;
    if (union) max = Math.max(max, inter / union);
  }
  return max;
}

export interface Candidate {
  concept_type: string;
  hook_idea: string;
  goal: string;
  rationale: string;
  facts_used: string[];
  suggested_asset_ids: string[];
}

export interface ScoreContext {
  recentTypes: string[];
  rotationK: number;
  recentHooks: string[];
  calendar: CalendarCandidate[];
  /** Promotions with their end date (YYYY-MM-DD or null). */
  promotions: { id: string; end_date: string | null }[];
  /** YYYY-MM-DD of the planned post, and of the post after it. */
  postDate: string;
  nextPostDate: string | null;
  photoUsage: Record<string, number>;
  photoSuitability: Record<string, string>;
  /** Thumbs up and down per concept type. */
  feedback: Record<string, { up: number; down: number }>;
  /** Verifiable facts the candidate states through its typed facts (count of prices, percents, dates). */
  factCount: (c: Candidate) => number;
}

export interface ScoreBreakdown {
  rotation: number;
  timing: number;
  photo: number;
  feedback: number;
  facts: number;
  hook: number;
  closure_penalty: number;
  total: number;
  time_critical: boolean;
  reasons: string[];
}

const round = (n: number) => Math.round(n * 10) / 10;
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/** The calendar item a candidate cites, if any. */
export function citedCalendar(c: Candidate, cal: CalendarCandidate[]): CalendarCandidate | null {
  const ref = c.facts_used.find((f) => f.startsWith("calendar:"))?.slice("calendar:".length);
  return ref ? cal.find((i) => i.id === ref) ?? null : null;
}

export function scoreCandidate(c: Candidate, ctx: ScoreContext): ScoreBreakdown {
  const reasons: string[] = [];
  // Rotation freshness (30).
  const fresh = rotationFreshness(c.concept_type, ctx.recentTypes, ctx.rotationK);
  const usedAgo = ctx.recentTypes.indexOf(c.concept_type);
  if (fresh === 1) reasons.push(usedAgo === -1 ? `${c.concept_type.replace(/_/g, " ")} has not been used yet` : `this type has not been used in ${usedAgo} video${usedAgo === 1 ? "" : "s"}`);
  const rotation = SCORE_WEIGHTS.rotation * fresh;

  // Timing relevance (25): owner event, then promotion ending soon, then holiday, then season.
  let timingFactor = 0;
  let timeCritical = false;
  const cal = citedCalendar(c, ctx.calendar);
  if (cal) {
    timingFactor = cal.source === "owner" && cal.kind === "event" ? 1 : cal.kind === "holiday" || cal.kind === "owner_holiday" ? 0.6 : cal.kind === "season" ? 0.35 : 0.3;
    reasons.push(describeWindow(cal));
    if (cal.source === "owner" && cal.kind === "event" && ctx.nextPostDate && cal.end < ctx.nextPostDate) timeCritical = true;
  }
  const promoId = c.facts_used.find((f) => f.startsWith("promotion:"))?.slice("promotion:".length);
  const promo = promoId ? ctx.promotions.find((p) => p.id === promoId) : null;
  if (promo?.end_date) {
    const left = daysBetween(ctx.postDate, promo.end_date);
    if (left >= 0 && left <= 3) {
      timingFactor = Math.max(timingFactor, 0.85);
      reasons.push(`the promotion ends in ${left} day${left === 1 ? "" : "s"}`);
    }
    if (ctx.nextPostDate && promo.end_date < ctx.nextPostDate) timeCritical = true;
  }
  const timing = SCORE_WEIGHTS.timing * timingFactor;

  // Freshness and animation suitability of the primary photo (20).
  const primary = c.suggested_asset_ids[0];
  const uses = primary ? ctx.photoUsage[primary] ?? 0 : 0;
  const suit = primary ? ({ high: 1, medium: 0.6, low: 0.2 } as Record<string, number>)[ctx.photoSuitability[primary] ?? "medium"] ?? 0.5 : 0;
  const photo = SCORE_WEIGHTS.photo * (0.5 / (1 + uses) + 0.5 * suit);
  if (primary && uses === 0) reasons.push("its main photo has not been used yet");

  // Feedback history for this type (10): Laplace-smoothed thumbs-up rate.
  const fb = ctx.feedback[c.concept_type] ?? { up: 0, down: 0 };
  const feedback = SCORE_WEIGHTS.feedback * ((fb.up + 1) / (fb.up + fb.down + 2));
  if (fb.up > fb.down && fb.up > 0) reasons.push(`you liked ${fb.up} video${fb.up === 1 ? "" : "s"} of this type`);

  // Fact richness (10).
  const facts = SCORE_WEIGHTS.facts * Math.min(1, ctx.factCount(c) / 2);

  // Hook distinctiveness against the last 10 hooks (5).
  const hook = SCORE_WEIGHTS.hook * (1 - hookOverlap(c.hook_idea, ctx.recentHooks));

  // A closure steers content and never skips a post: it only lowers visit-inviting ideas.
  const closure = closureNear(ctx.calendar, ctx.postDate);
  const closurePenalty = closure && VISIT_INVITING_TYPES.includes(c.concept_type as ConceptType) ? CLOSURE_PENALTY : 0;
  if (closurePenalty) reasons.push(`lowered because you are closed (${closure!.name})`);

  const total = Math.max(0, Math.min(100, rotation + timing + photo + feedback + facts + hook - closurePenalty));
  return { rotation: round(rotation), timing: round(timing), photo: round(photo), feedback: round(feedback), facts: round(facts), hook: round(hook), closure_penalty: closurePenalty, total: round(total), time_critical: timeCritical, reasons };
}

export interface Scored<T> {
  candidate: T;
  score: ScoreBreakdown;
  index: number;
}

/**
 * Picks the winner. A time-critical candidate (an owner event or promotion that
 * expires before the next planned post) beats any generic idea. Otherwise the
 * highest score wins; when the top two are within the margin, a tie-break is needed.
 */
export function selectCandidate<T>(scored: Scored<T>[], margin: number = LIMITS.tieBreakMargin): { winner: Scored<T>; tieBreak: [Scored<T>, Scored<T>] | null } {
  const critical = scored.filter((s) => s.score.time_critical);
  const pool = (critical.length ? critical : scored).slice().sort((a, b) => b.score.total - a.score.total || a.index - b.index);
  const [first, second] = pool;
  if (second && first.score.total - second.score.total <= margin) return { winner: first, tieBreak: [first, second] };
  return { winner: first, tieBreak: null };
}

/** Plain-words "why this idea", e.g. "chosen because a holiday starts in 6 days and this type has not been used in 3 videos". */
export function whyText(b: ScoreBreakdown): string {
  const parts = b.reasons.filter((r) => !r.startsWith("lowered"));
  if (b.time_critical) parts.unshift("it is time-critical: it expires before the next planned post");
  if (!parts.length) return `chosen as the best-scoring idea (${b.total} of 100)`;
  return `chosen because ${parts.slice(0, 3).join(" and ")}`;
}

/** Number of prices, percents and dates in a set of fact texts (fact richness). */
export function countVerifiable(texts: string[]): number {
  return texts.reduce((n, t) => n + extractFacts(t).filter((f) => f.kind === "price" || f.kind === "percent" || f.kind === "date").length, 0);
}

/** Suggest ideas shows the top 3 candidates of different types. */
export function topDistinctTypes<T extends { candidate: { concept_type: string } }>(scored: (T & { score: ScoreBreakdown })[], n = 3): T[] {
  const out: T[] = [];
  for (const s of [...scored].sort((a, b) => b.score.total - a.score.total)) {
    if (out.some((o) => o.candidate.concept_type === s.candidate.concept_type)) continue;
    out.push(s);
    if (out.length >= n) break;
  }
  return out;
}
