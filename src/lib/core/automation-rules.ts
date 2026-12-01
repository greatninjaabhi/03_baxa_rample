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
  /** Set by the owner: kept in the library but never used in videos. */
  disabled?: boolean;
  created_at?: string | Date;
}

/** FR-31.12: customer faces only with consent; low-resolution photos are excluded. */
export function photoEligibility(a: AssetLike): { eligible: boolean; reason?: string } {
  if (a.disabled) return { eligible: false, reason: "disabled" };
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

/** A hook is never repeated within 14 days (normalized text). Type and photo variety use rotation instead (AM4-16). */
export function hookRepeated(hook: string, history: HistoryItem[], now: Date): boolean {
  const since = now.getTime() - LIMITS.varietyWindowDays * 86_400_000;
  const n = normalizeHook(hook);
  return history.some((h) => new Date(h.created_at).getTime() >= since && normalizeHook(h.hook) === n);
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
export function technicalCheck(probe: ProbeResult, plannedDurationS: number, toleranceS = 0.5, voice?: { scenesWithText: number; scenesWithAudio: number }) {
  const failures: string[] = [];
  // AM4-6: an audio track (music or a silent bed) alone does not satisfy the audio check when a scene has a line to speak.
  if (voice && voice.scenesWithAudio < voice.scenesWithText)
    failures.push(`${voice.scenesWithText - voice.scenesWithAudio} scene(s) with voiceover text have no voiceover audio`);
  if (probe.durationS === null || Math.abs(probe.durationS - plannedDurationS) > toleranceS)
    failures.push(`duration ${probe.durationS ?? "unknown"}s differs from planned ${plannedDurationS}s`);
  if (probe.width !== 1080 || probe.height !== 1920) failures.push(`resolution ${probe.width}x${probe.height} is not 1080x1920`);
  if (!probe.hasAudio) failures.push("no audio track");
  return { passed: failures.length === 0, failures };
}

/** Every final check, logged to check_results (v4 adds automatic_mode, policy, visual_qa and voice). */
export const CHECK_NAMES = ["human", "technical", "fact_validator", "consent", "caption", "account", "owner_limits", "disclosure", "automatic_mode", "policy", "visual_qa", "voice"] as const;
export type CheckName = (typeof CHECK_NAMES)[number];

export interface NamedCheck {
  name: CheckName;
  passed: boolean;
  detail: string;
}

export function allPassed(checks: NamedCheck[]): boolean {
  return checks.every((c) => c.passed);
}

// ---------------------------------------------------------------- v4: skip codes and the retry ladder (AM4-3, AM4-9)

export type SkipCategory = "owner_fixable" | "not_fixable" | "limit" | "advance";

export interface SkipInfo {
  category: SkipCategory;
  /** The sentence shown to the owner on the Marketing status panel. */
  message: string;
  link: string;
  linkLabel: string;
}

/** One plain-words sentence per skip code. A new code cannot ship without one (snapshot test). */
export const SKIP_CODES: Record<string, SkipInfo> = {
  not_opted_in: { category: "advance", message: "No video: Automatic Mode is off.", link: "/marketing", linkLabel: "Turn it on" },
  paused: { category: "advance", message: "No video this time: Automatic Mode is paused.", link: "/marketing", linkLabel: "Resume" },
  no_consent: { category: "owner_fixable", message: "No video this week: confirm the consent box for your Automatic Mode setting.", link: "/marketing", linkLabel: "Open Marketing" },
  library: { category: "owner_fixable", message: `No video this week: add photos until you have at least ${LIMITS.libraryMinPhotos} usable photos from ${LIMITS.libraryMinAreas} different areas.`, link: "/onboarding", linkLabel: "Open the photo library" },
  connection: { category: "owner_fixable", message: "No video this week: reconnect Instagram so Rample can post.", link: "/marketing", linkLabel: "Connect Instagram" },
  weekly_cap: { category: "limit", message: "No video yet: your weekly video limit is reached. The next video is planned once it clears.", link: "/marketing", linkLabel: "Change the limit" },
  min_gap: { category: "limit", message: `No video yet: the last automatic post was less than ${LIMITS.minHoursBetweenAutoPosts} hours ago. Rample tries again once the gap clears.`, link: "/marketing", linkLabel: "Open Marketing" },
  concept: { category: "not_fixable", message: "No video this time: Rample could not come up with a valid idea from your profile. It tries again automatically.", link: "/profile", linkLabel: "Add services or a promotion" },
  brief_facts: { category: "not_fixable", message: "No video this time: the idea stated a fact Rample could not verify, so it was dropped. It tries again automatically.", link: "/profile", linkLabel: "Check your profile" },
  validator: { category: "not_fixable", message: "No video this time: the storyboard did not pass validation. Rample tries again automatically.", link: "/marketing", linkLabel: "Open Marketing" },
  error: { category: "not_fixable", message: "No video this time: something went wrong while preparing it. Rample tries again automatically.", link: "/marketing", linkLabel: "Open Marketing" },
  stuck: { category: "not_fixable", message: "No video this time: the run stopped before it finished. Rample tries again automatically.", link: "/marketing", linkLabel: "Open Marketing" },
};

export function skipInfo(code: string | null | undefined): SkipInfo {
  return (code && SKIP_CODES[code]) || SKIP_CODES.error;
}

/** Owner-fixable skips retry at +1 h, +6 h and +24 h, then advance to the next slot. */
export const OWNER_FIXABLE_RETRY_HOURS = [1, 6, 24];
/** Other skips (and thrown errors) retry once after 1 hour, then advance and notify. */
export const NOT_FIXABLE_RETRY_HOURS = [1];

export interface RetryPlan {
  runAt: Date;
  retryCount: number;
  retryKind: SkipCategory | null;
  /** True when the ladder ran out and the run advanced to the next slot. */
  gaveUp: boolean;
  /** Whether the owner should be told now. */
  notify: boolean;
}

/** AM4-3: where next_run_at goes after a run ends without starting a video. */
export function retryPlan(category: SkipCategory, retryCount: number, now: Date, opts: { nextSlotRunAt: Date; limitClearsAt?: Date | null }): RetryPlan {
  const h = (n: number) => new Date(now.getTime() + n * 3_600_000);
  if (category === "limit") {
    const at = opts.limitClearsAt && opts.limitClearsAt > now ? opts.limitClearsAt : h(1);
    return { runAt: at, retryCount: 0, retryKind: null, gaveUp: false, notify: false };
  }
  if (category === "advance") return { runAt: opts.nextSlotRunAt, retryCount: 0, retryKind: null, gaveUp: false, notify: false };
  const ladder = category === "owner_fixable" ? OWNER_FIXABLE_RETRY_HOURS : NOT_FIXABLE_RETRY_HOURS;
  if (retryCount < ladder.length) {
    return { runAt: h(ladder[retryCount]), retryCount: retryCount + 1, retryKind: category, gaveUp: false, notify: category === "owner_fixable" && retryCount === 0 };
  }
  return { runAt: opts.nextSlotRunAt, retryCount: 0, retryKind: null, gaveUp: true, notify: category === "not_fixable" };
}

// ---------------------------------------------------------------- v4: in-flight changes (AM4-1)

export type Setting = "off" | "review_first" | "auto_post";
export type PostingDecision = "auto_post" | "review_first" | "off" | "paused";

/**
 * The owner's current setting, compared with the setting the run was created
 * under, decides at every point up to posting. A setting never upgrades an
 * existing run from Review first to Auto-post.
 */
export function postingDecision(runSetting: "review_first" | "auto_post", current: Setting, paused: boolean): PostingDecision {
  if (current === "off") return "off";
  if (paused) return "paused";
  if (runSetting === "review_first" || current === "review_first") return "review_first";
  return "auto_post";
}

export const HELD_OFF_REASON = "Automatic Mode was turned off";
