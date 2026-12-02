// Fixed vocabularies from PRD v3 (Sections 3.1, 5.2, 6.2, 6.4, 6.5).

/** 11 photo areas. */
export const AREAS = [
  "storefront",
  "sign",
  "interior_wide",
  "workstation",
  "products",
  "finished_work",
  "wash_station",
  "waiting_area",
  "reception",
  "team",
  "detail",
] as const;
export type Area = (typeof AREAS)[number];

/** Shots the onboarding asks for (Section 3.1). */
export const REQUESTED_SHOTS: { area: Area; label: string; requiresConsentNote?: boolean }[] = [
  { area: "storefront", label: "Storefront from the street" },
  { area: "interior_wide", label: "Wide shot of the interior" },
  { area: "sign", label: "Your sign or logo on the wall" },
  { area: "workstation", label: "A workstation, chair, counter, or bench" },
  { area: "products", label: "Products you sell or use" },
  { area: "finished_work", label: "Finished work (only with customer consent if a face shows)", requiresConsentNote: true },
];

export const ANGLES = ["wide", "medium", "close_up", "over_the_shoulder", "from_behind", "overhead", "eye_level"] as const;
export type Angle = (typeof ANGLES)[number];

export const MOTION_TAGS = [
  "camera_push",
  "pan",
  "parallax",
  "environment_motion",
  "light_change",
  "hands_motion",
  "steam_or_smoke",
  "water_motion",
  "fabric_or_hair_motion",
] as const;
export type MotionTag = (typeof MOTION_TAGS)[number];

export const QUALITY_ISSUES = ["blurry", "dark", "overexposed", "cluttered", "low_resolution", "tilted", "watermark"] as const;

/** Registry best_for / avoid_for vocabulary of 10 (Section 5.2). UI/UX may extend it. */
export const ROUTER_TAGS = [
  "camera push",
  "environment motion",
  "hair close-up",
  "hands with tools",
  "back-of-person",
  "face visible",
  "wide interior",
  "storefront exterior",
  "subtle light change",
  "product detail",
  "visible text",
] as const;
export type RouterTag = (typeof ROUTER_TAGS)[number];

export const SHOT_TYPES = ["close_up", "over_the_shoulder", "from_behind", "wide", "detail", "medium", "product"] as const;
export type ShotType = (typeof SHOT_TYPES)[number];

export const SCENE_ROLES = ["hook", "showcase", "proof", "cta"] as const;
export type SceneRole = (typeof SCENE_ROLES)[number];

/** Every scene is an AI-animated clip. "end_card" is the closing call-to-action clip (logo and large text added in assembly). */
export const TREATMENTS = ["animate", "end_card"] as const;
export type Treatment = (typeof TREATMENTS)[number];

/** The five v3 types plus the five v4 types (AM4-16). Tips and testimonials are out of scope. */
export const CONCEPT_TYPES = [
  "offer",
  "service_showcase",
  "space_highlight",
  "welcome",
  "booking_reminder",
  "seasonal",
  "event",
  "team_intro",
  "process",
  "location_spotlight",
] as const;
export type ConceptType = (typeof CONCEPT_TYPES)[number];

/** Concepts that invite a visit; a closure lowers their score for posts that land in or just before it (AM4-15). */
export const VISIT_INVITING_TYPES: ConceptType[] = ["welcome", "booking_reminder", "location_spotlight"];

/** Business details that may appear as on-screen text in details_only mode (AM4-11). */
export const DETAIL_KINDS = ["offer", "address", "hours", "cta", "none"] as const;
export type DetailKind = (typeof DETAIL_KINDS)[number];

export const PLATFORMS = ["instagram_reels", "tiktok"] as const;

export const WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"] as const;
export type Weekday = (typeof WEEKDAYS)[number];

/** Storyboard limits (Section 6.4, FR-33). */
export const LIMITS = {
  runtimeMin: 6,
  runtimeMax: 30,
  runtimeTargetMin: 10,
  runtimeTargetMax: 15,
  sceneMin: 1,
  sceneMax: 8,
  hookMax: 3,
  /** A scene whose photo shows text (a sign, logo or menu) stays short: video models warp text more the longer a clip runs. */
  textSceneMax: 5,
  scenesTargetMin: 3,
  scenesTargetMax: 5,
  overlayMaxChars: 90,
  voiceoverWordsPerSecond: 2.8,
  maxRenderAttemptsPerScene: 3,
  libraryMinPhotos: 6,
  libraryMinAreas: 4,
  minPhotoShortSide: 720,
  varietyWindowDays: 14,
  reviewFirstExpiryDays: 7,
  minHoursBetweenAutoPosts: 24,
  weeklyCapDefault: 1,
  weeklyCapMax: 3,
  reevaluationWindowDays: 60,
  defaultCadenceDays: 7,
  // v4 (proposals, AM4-3, AM4-7, AM4-11, AM4-12, AM4-17)
  runLeaseMinutes: 30,
  stuckRunMinutes: 30,
  maxDetailOverlays: 3,
  minDetailOverlaySeconds: 2,
  captionMaxChars: 2200,
  maxHashtags: 15,
  maxAlwaysHashtags: 5,
  candidatesPerRun: 4,
  candidatesPerSuggest: 6,
  tieBreakMargin: 5,
  reminderDayOfExpiry: 5,
} as const;

/** Which router tags a scene implies, derived from its shot and photo tags. */
export function sceneRouterTags(input: {
  shotType: string;
  area?: string | null;
  angle?: string | null;
  facesVisible?: boolean;
  textVisible?: boolean;
  motionTags?: string[];
  subjectDescription?: string | null;
  motionPrompt?: string;
}): RouterTag[] {
  const tags = new Set<RouterTag>();
  const text = `${input.subjectDescription ?? ""} ${input.motionPrompt ?? ""}`.toLowerCase();
  if (input.facesVisible) tags.add("face visible");
  if (input.textVisible) tags.add("visible text");
  if (input.shotType === "from_behind" || input.angle === "from_behind" || input.shotType === "over_the_shoulder") tags.add("back-of-person");
  if (input.shotType === "wide" || input.area === "interior_wide") tags.add("wide interior");
  if (input.area === "storefront" || input.area === "sign") tags.add("storefront exterior");
  if (input.shotType === "detail" || input.shotType === "product" || input.area === "products" || input.area === "finished_work") tags.add("product detail");
  if (/\bhands?\b|tool|clipper|scissor|knife|piping|brush|whisk/.test(text) || input.motionTags?.includes("hands_motion")) tags.add("hands with tools");
  if (/\bhair\b|fade|braid|curl/.test(text) && (input.shotType === "close_up" || input.shotType === "detail")) tags.add("hair close-up");
  if (input.motionTags?.includes("camera_push") || /push in|dolly|camera push/.test(text)) tags.add("camera push");
  if (input.motionTags?.includes("light_change") || /light|glow|sunlight|flicker/.test(text)) tags.add("subtle light change");
  if (
    input.motionTags?.some((m) => ["environment_motion", "steam_or_smoke", "water_motion", "fabric_or_hair_motion"].includes(m)) ||
    /steam|smoke|plants?|leaves|water|breeze/.test(text)
  )
    tags.add("environment motion");
  return [...tags];
}
