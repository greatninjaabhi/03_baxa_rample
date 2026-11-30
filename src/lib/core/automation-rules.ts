// Automatic Mode rules: library minimum, photo eligibility, variety, earned
// eligibility, final checks, technical checks (PRD Sections 3.1, 6.2, 7).
import { LIMITS, REQUESTED_SHOTS, type Area } from "./vocab";

export interface AssetLike {
  id: string;
  area: string | null;
  tag_status: string;
  low_res: boolean;
  bad_orientation: boolean;
  customer_face: boolean;
  consent: boolean;
  animation_suitability: string;
  created_at?: string | Date;
}

/** FR-31.12: customer faces only with consent; low-resolution photos are excluded. */
export function photoEligibility(a: AssetLike): { eligible: boolean; reason?: string } {
  if (a.tag_status !== "tagged") return { eligible: false, reason: "not tagged yet" };
  if (a.low_res) return { eligible: false, reason: "low resolution" };
  if (a.bad_orientation) return { eligible: false, reason: "unusable orientation" };
  if (a.customer_face && !a.consent) return { eligible: false, reason: "shows a customer's face without consent" };
  return { eligible: true };
}

export function libraryStatus(assets: AssetLike[]) {
  const eligible = assets.filter((a) => photoEligibility(a).eligible);
  const areas = new Set(eligible.map((a) => a.area).filter(Boolean) as string[]);
  const missingShots = REQUESTED_SHOTS.filter((s) => !areas.has(s.area as Area));
  return {
    eligibleCount: eligible.length,
    areaCount: areas.size,
    areas: [...areas],
    missingShots,
    meetsMinimum: eligible.length >= LIMITS.libraryMinPhotos && areas.size >= LIMITS.libraryMinAreas,
  };
}

export interface HistoryItem {
  concept_type: string;
  hook: string;
  primary_asset_id: string | null;
  created_at: string | Date;
}

export function normalizeHook(h: string): string {
  return h.toLowerCase().replace(/[^a-z0-9 ]/g, "").replace(/\s+/g, " ").trim();
}

/** FR-31.13: no repeated concept type, hook, or primary photo within 14 days. During a steer the type may repeat. */
export function varietyViolations(
  candidate: { concept_type: string; hook: string; primary_asset_id: string | null },
  history: HistoryItem[],
  opts: { now: Date; steerActive: boolean },
): string[] {
  const since = opts.now.getTime() - LIMITS.varietyWindowDays * 86_400_000;
  const recent = history.filter((h) => new Date(h.created_at).getTime() >= since);
  const v: string[] = [];
  if (!opts.steerActive && recent.some((h) => h.concept_type === candidate.concept_type))
    v.push(`concept type ${candidate.concept_type} was used in the last ${LIMITS.varietyWindowDays} days`);
  if (recent.some((h) => normalizeHook(h.hook) === normalizeHook(candidate.hook))) v.push("the same hook was used recently");
  if (candidate.primary_asset_id && recent.some((h) => h.primary_asset_id === candidate.primary_asset_id))
    v.push("the same primary photo was used recently");
  return v;
}

export interface EligibilityInput {
  setting: "off" | "review_first" | "auto_post";
  consentSetting: string | null;
  paused: boolean;
  libraryOk: boolean;
  connectionOk: boolean;
  runsThisWeek: number;
  weeklyCap: number;
  hoursSinceLastAutoPost: number | null;
}

/** The Auto-post consent screen also covers Review first (it states credit spending and publishing). */
export function consentCovers(consentSetting: string | null, setting: string): boolean {
  return consentSetting === setting || (setting === "review_first" && consentSetting === "auto_post");
}

/** FR-31.8: checks before any generation. Returns the reasons a run must be skipped. */
export function runEligibility(i: EligibilityInput): { eligible: boolean; reasons: { code: string; message: string; ownerFixable: boolean }[] } {
  const reasons: { code: string; message: string; ownerFixable: boolean }[] = [];
  if (i.setting === "off") reasons.push({ code: "not_opted_in", message: "Automatic Mode is off", ownerFixable: false });
  else if (!consentCovers(i.consentSetting, i.setting)) reasons.push({ code: "no_consent", message: "The owner has not confirmed the consent screen for this setting", ownerFixable: true });
  if (i.paused) reasons.push({ code: "paused", message: "Automatic Mode is paused", ownerFixable: false });
  if (!i.libraryOk) reasons.push({ code: "library", message: `The photo library needs at least ${LIMITS.libraryMinPhotos} eligible photos covering ${LIMITS.libraryMinAreas} areas`, ownerFixable: true });
  if (!i.connectionOk) reasons.push({ code: "connection", message: "Instagram is not connected or needs reconnecting", ownerFixable: true });
  if (i.runsThisWeek >= i.weeklyCap) reasons.push({ code: "weekly_cap", message: `The weekly cap of ${i.weeklyCap} video(s) is reached`, ownerFixable: false });
  if (i.hoursSinceLastAutoPost !== null && i.hoursSinceLastAutoPost < LIMITS.minHoursBetweenAutoPosts)
    reasons.push({ code: "min_gap", message: `Less than ${LIMITS.minHoursBetweenAutoPosts} hours since the last automatic post`, ownerFixable: false });
  return { eligible: reasons.length === 0, reasons };
}

export interface ProbeResult {
  durationS: number | null;
  width: number | null;
  height: number | null;
  hasAudio: boolean;
}

/** FR-32: duration, 1080x1920, and audio. Not visual QA. */
export function technicalCheck(probe: ProbeResult, plannedDurationS: number, toleranceS = 0.5) {
  const failures: string[] = [];
  if (probe.durationS === null || Math.abs(probe.durationS - plannedDurationS) > toleranceS)
    failures.push(`duration ${probe.durationS ?? "unknown"}s differs from planned ${plannedDurationS}s`);
  if (probe.width !== 1080 || probe.height !== 1920) failures.push(`resolution ${probe.width}x${probe.height} is not 1080x1920`);
  if (!probe.hasAudio) failures.push("no audio track");
  return { passed: failures.length === 0, failures };
}

export interface NamedCheck {
  name: "human" | "technical" | "fact_validator" | "consent" | "caption" | "account" | "owner_limits" | "disclosure";
  passed: boolean;
  detail: string;
}

export function allPassed(checks: NamedCheck[]): boolean {
  return checks.every((c) => c.passed);
}
