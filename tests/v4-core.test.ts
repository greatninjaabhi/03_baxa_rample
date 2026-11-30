// PRD v4 unit tests for the pure rules (no database).
import { describe, expect, it } from "vitest";
import { HELD_OFF_REASON, postingDecision, retryPlan, runEligibility, SKIP_CODES, skipInfo, technicalCheck } from "@/lib/core/automation-rules";
import { buildTypedFacts, deriveCta } from "@/lib/core/brief";
import { activeCalendarItems, calendarFactTexts, closureNear, type OwnerCalendarItem } from "@/lib/core/calendar";
import { BUILTIN_CALENDAR, nthWeekday, resolveBuiltin } from "@/lib/core/calendar-builtin";
import { applyCaptionPrefs, captionRuleFailures, findBanned, normalizeCaptionPrefs } from "@/lib/core/caption-prefs";
import { contrastRatio, DEFAULT_CAPTION_STYLE, fitText, MIN_CONTRAST, normalizeCaptionStyle, PRESETS, REELS_SAFE, SIZES, COLORS, POSITIONS, subtitlePages, textBox, textContrast, FRAME, blockHeight } from "@/lib/core/caption-style";
import { detailsToDraw, verifyDetail, type DetailSources } from "@/lib/core/details";
import { buildFactSources, validateFacts } from "@/lib/core/facts";
import { eligibleTypes, hookOverlap, primaryPhotoBlocked, rotationFreshness, rotationWindow, scoreCandidate, selectCandidate, typePrerequisite, whyText, SCORE_WEIGHTS, type PrereqContext, type ScoreContext } from "@/lib/core/ideation";
import { defaultSlots, effectiveSlots, intervalHours, leadHoursFrom, nextRunPlan, nextSlotAfter, postTiming, zonedParts, zonedToUtc, ASAP } from "@/lib/core/schedule";
import { planTexts } from "@/lib/core/text-plan";
import { sceneVerdict, videoVerdict } from "@/lib/core/visual-qa";
import { LIMITS } from "@/lib/core/vocab";

const TZ = "America/Chicago";

describe("AM4-4 / AM4-7 schedule", () => {
  it("cap sets the cadence: 7, 3.5 and 2.33 days", () => {
    expect(intervalHours(1)).toBe(168);
    expect(intervalHours(2)).toBe(84);
    expect(intervalHours(3)).toBeCloseTo(56, 5);
  });
  it("defaults one slot per video per week", () => {
    expect(defaultSlots(1)).toEqual([{ weekday: "tue", time: "11:00" }]);
    expect(defaultSlots(2).map((s) => s.weekday)).toEqual(["tue", "fri"]);
    expect(defaultSlots(3).map((s) => s.weekday)).toEqual(["mon", "wed", "fri"]);
    expect(effectiveSlots([{ weekday: "sat", time: "09:30" }], 2)).toEqual(defaultSlots(2)); // count must equal the cap
    expect(effectiveSlots(ASAP, 2)).toEqual([]);
  });
  it("resolves a local time through the IANA zone across a DST change", () => {
    // US DST ends Sunday Nov 1 2026: 11:00 CDT is 16:00Z before, 11:00 CST is 17:00Z after.
    expect(zonedToUtc(2026, 10, 27, 11, 0, TZ).toISOString()).toBe("2026-10-27T16:00:00.000Z");
    expect(zonedToUtc(2026, 11, 3, 11, 0, TZ).toISOString()).toBe("2026-11-03T17:00:00.000Z");
    // DST starts Sunday Mar 8 2026.
    expect(zonedToUtc(2026, 3, 3, 11, 0, TZ).toISOString()).toBe("2026-03-03T17:00:00.000Z");
    expect(zonedToUtc(2026, 3, 10, 11, 0, TZ).toISOString()).toBe("2026-03-10T16:00:00.000Z");
    const slot = nextSlotAfter(new Date("2026-10-28T00:00:00Z"), defaultSlots(1), TZ)!;
    expect(slot.toISOString()).toBe("2026-11-03T17:00:00.000Z");
    expect(zonedParts(slot, TZ)).toMatchObject({ hour: 11, minute: 0, weekday: 1 });
  });
  it("plans the run before its slot by the lead, never at once", () => {
    const now = new Date("2026-11-30T12:00:00Z"); // Monday
    const plan = nextRunPlan(now, { slots: defaultSlots(1), timezone: TZ, cap: 1, leadHours: 6 });
    expect(plan.targetPostAt!.toISOString()).toBe("2026-12-01T17:00:00.000Z");
    expect(plan.runAt.toISOString()).toBe("2026-12-01T11:00:00.000Z");
    // Too close to the slot for the lead: the next week's slot.
    const late = nextRunPlan(new Date("2026-12-01T13:00:00Z"), { slots: defaultSlots(1), timezone: TZ, cap: 1, leadHours: 6 });
    expect(late.targetPostAt!.toISOString()).toBe("2026-12-08T17:00:00.000Z");
    const asap = nextRunPlan(now, { slots: [], timezone: TZ, cap: 2, leadHours: 6 });
    expect(asap.targetPostAt).toBeNull();
    expect(asap.runAt.getTime() - now.getTime()).toBe(84 * 3_600_000);
  });
  it("posts at the slot; late inside the 6-hour grace window posts now; later moves to the next slot", () => {
    const slot = new Date("2026-12-01T17:00:00Z");
    const s = { slots: defaultSlots(1), timezone: TZ };
    expect(postTiming(new Date("2026-12-01T12:00:00Z"), slot, s)).toEqual({ action: "wait", until: slot });
    expect(postTiming(new Date("2026-12-01T22:30:00Z"), slot, s).action).toBe("post_now");
    const late = postTiming(new Date("2026-12-01T23:30:00Z"), slot, s);
    expect(late.action).toBe("late");
    if (late.action === "late") expect(late.nextSlot!.toISOString()).toBe("2026-12-08T17:00:00.000Z");
    expect(postTiming(new Date(), null, s).action).toBe("post_now");
  });
  it("uses the measured 90th percentile once there are 10 completed runs", () => {
    expect(leadHoursFrom([1, 2, 3])).toBe(6);
    expect(leadHoursFrom([1, 1, 1, 1, 1, 1, 1, 1, 2, 9])).toBe(2);
  });
});

describe("AM4-3 retry ladder", () => {
  const now = new Date("2026-12-01T10:00:00Z");
  const next = new Date("2026-12-08T11:00:00Z");
  it("owner-fixable skips retry at +1 h, +6 h, +24 h, then advance", () => {
    const r1 = retryPlan("owner_fixable", 0, now, { nextSlotRunAt: next });
    expect(r1.runAt.getTime() - now.getTime()).toBe(3_600_000);
    expect(r1.notify).toBe(true);
    expect(retryPlan("owner_fixable", 1, now, { nextSlotRunAt: next }).runAt.getTime() - now.getTime()).toBe(6 * 3_600_000);
    expect(retryPlan("owner_fixable", 2, now, { nextSlotRunAt: next }).runAt.getTime() - now.getTime()).toBe(24 * 3_600_000);
    const gave = retryPlan("owner_fixable", 3, now, { nextSlotRunAt: next });
    expect(gave).toMatchObject({ runAt: next, gaveUp: true, retryCount: 0 });
  });
  it("other skips and thrown errors retry once after 1 hour, then advance and notify", () => {
    expect(retryPlan("not_fixable", 0, now, { nextSlotRunAt: next }).runAt.getTime() - now.getTime()).toBe(3_600_000);
    expect(retryPlan("not_fixable", 1, now, { nextSlotRunAt: next })).toMatchObject({ runAt: next, gaveUp: true, notify: true });
  });
  it("a limit waits until it clears", () => {
    const clears = new Date("2026-12-02T09:00:00Z");
    expect(retryPlan("limit", 0, now, { nextSlotRunAt: next, limitClearsAt: clears }).runAt).toEqual(clears);
  });
  it("has one plain-words message per skip code (a new code cannot ship without one)", () => {
    const codes = runEligibility({ setting: "off", consentSetting: null, paused: true, libraryOk: false, connectionOk: false, runsThisWeek: 9, weeklyCap: 1, hoursSinceLastAutoPost: 1 }).reasons.map((r) => r.code);
    for (const code of [...codes, "concept", "brief_facts", "validator", "error", "stuck"]) {
      expect(SKIP_CODES[code], code).toBeDefined();
      expect(skipInfo(code).message).toMatch(/^No video/);
    }
    expect(Object.fromEntries(Object.entries(SKIP_CODES).map(([k, v]) => [k, `${v.category}: ${v.message} [${v.linkLabel} -> ${v.link}]`]))).toMatchSnapshot();
  });
});

describe("AM4-1 in-flight setting changes", () => {
  it("decides each row of the table", () => {
    expect(postingDecision("auto_post", "auto_post", false)).toBe("auto_post");
    expect(postingDecision("auto_post", "review_first", false)).toBe("review_first");
    expect(postingDecision("auto_post", "off", false)).toBe("off");
    expect(postingDecision("review_first", "off", false)).toBe("off");
    expect(postingDecision("review_first", "auto_post", false)).toBe("review_first"); // never upgrades
    expect(postingDecision("auto_post", "auto_post", true)).toBe("paused");
    expect(HELD_OFF_REASON).toBe("Automatic Mode was turned off");
  });
});

describe("AM4-6 technical check needs the voiceover", () => {
  it("fails when a scene with text has no audio, even with a music bed", () => {
    const probe = { durationS: 12, width: 1080, height: 1920, hasAudio: true };
    expect(technicalCheck(probe, 12, 0.5, { scenesWithText: 4, scenesWithAudio: 4 }).passed).toBe(true);
    const r = technicalCheck(probe, 12, 0.5, { scenesWithText: 4, scenesWithAudio: 2 });
    expect(r.passed).toBe(false);
    expect(r.failures[0]).toMatch(/2 scene\(s\) with voiceover text have no voiceover audio/);
    expect(technicalCheck(probe, 12, 0.5, { scenesWithText: 0, scenesWithAudio: 0 }).passed).toBe(true); // intentionally empty voiceover
  });
});

describe("AM4-11 caption style", () => {
  const longOverlay = "Holiday fades, beard trims and hot towel shaves all week long at the best chair in town!!";
  it("every preset, size, position and color reaches 4.5:1 contrast", () => {
    for (const preset of [null, ...PRESETS]) for (const size of SIZES) for (const position of POSITIONS) for (const color of COLORS) for (const text_mode of ["details_only", "captions"] as const)
      for (const brand of [null, "#ffcc00", "#767676", "#1a1a1a", "#2b59c3"]) for (const role of ["subtitle", "overlay", "end_card"] as const) {
        const st = normalizeCaptionStyle({ text_mode, preset, size, position, color });
        const box = textBox(role, st, brand);
        expect(textContrast(box), `${preset}/${size}/${color}/${brand}/${role}`).toBeGreaterThanOrEqual(MIN_CONTRAST);
      }
  });
  it("brand preset picks white or black by luminance and falls back to classic", () => {
    const st = normalizeCaptionStyle({ preset: "brand" });
    expect(textBox("overlay", st, "#ffcc00").fontColor).toBe("#000000");
    expect(textBox("overlay", st, "#1a1a1a").fontColor).toBe("#ffffff");
    expect(textBox("overlay", st, null).preset).toBe("classic");
    expect(contrastRatio("#ffffff", "#000000")).toBeCloseTo(21, 0);
  });
  it("classic reproduces v3 geometry exactly", () => {
    const st = normalizeCaptionStyle({ text_mode: "captions" });
    expect(textBox("subtitle", st, null)).toMatchObject({ preset: "classic", fontSize: 46, yFrac: 0.8, boxBorder: 18, lineSpacing: 10 });
    expect(textBox("overlay", st, null)).toMatchObject({ preset: "classic", fontSize: 68, yFrac: 0.16 });
    expect(textBox("end_card", st, null)).toMatchObject({ fontSize: 84, yFrac: 0.52 });
  });
  it("fits the longest allowed overlay in 3 lines inside the safe area, dropping a size step if needed", () => {
    expect(longOverlay.length).toBeLessThanOrEqual(LIMITS.overlayMaxChars);
    for (const preset of ["reels_safe", "bold", "minimal", "brand"] as const) for (const position of POSITIONS) {
      const f = fitText(longOverlay, "overlay", normalizeCaptionStyle({ preset, size: "large", position }), "#2b59c3");
      expect(f.overflow, `${preset}/${position}`).toBe(false);
      expect(f.lines.length).toBeLessThanOrEqual(3);
      expect(f.lines.join(" ")).toBe(longOverlay); // text is never altered by styling
      expect(f.box.yFrac + blockHeight(f.box, f.lines.length) / FRAME.height).toBeLessThanOrEqual(REELS_SAFE.bottom + 1e-9);
      expect(f.box.areaX + f.box.areaW).toBeLessThanOrEqual(FRAME.width - REELS_SAFE.right);
    }
  });
  it("splits the longest voiceover into pages of at most 3 lines over the scene", () => {
    const words = Array.from({ length: Math.ceil(8 * LIMITS.voiceoverWordsPerSecond) }, (_, i) => `word${i}`).join(" ");
    const pages = subtitlePages(words, 8, normalizeCaptionStyle({ text_mode: "captions" }), null);
    expect(pages.length).toBeGreaterThan(1);
    for (const p of pages) expect(p.lines.length).toBeLessThanOrEqual(3);
    expect(pages.map((p) => p.lines.join(" ")).join(" ")).toBe(words);
    expect(pages[pages.length - 1].endS).toBeCloseTo(8, 1);
  });
});

describe("AM4-11 details only", () => {
  const src: DetailSources = { offer: { text: "$25 fades on Tuesdays", price: "25" }, services: [{ name: "Beard trim", price: "15" }], address: "1200 S Congress Ave, Austin, TX", hours: "", promotionDays: ["tuesday"], cta: "Book online, link in bio" };
  it("verifies tags against the sources and draws the source text", () => {
    expect(verifyDetail("offer", "Only $25 this week!", src)).toEqual({ kind: "offer", text: "$25 fades on Tuesdays" });
    expect(verifyDetail("offer", "Beard trims $15", src)).toEqual({ kind: "offer", text: "Beard trim · $15" });
    expect(verifyDetail("offer", "Fresh looks for the season", src).kind).toBe("none"); // a decorative line tagged as offer
    expect(verifyDetail("address", "1200 S Congress Ave", src).text).toBe(src.address);
    expect(verifyDetail("address", "Downtown Dallas", src).kind).toBe("none");
    expect(verifyDetail("hours", "Tuesdays", src).kind).toBe("hours");
    expect(verifyDetail("hours", "Open Sundays", src).kind).toBe("none");
    expect(verifyDetail("cta", "Book online, link in bio", src).kind).toBe("cta");
    expect(verifyDetail("cta", "Call now", src).kind).toBe("none");
  });
  const scenes = [
    { scene_order: 1, role: "hook", treatment: "animate", duration_s: 3, on_screen_text: "So fresh", detail_kind: "none", voiceover: "Fresh fades" },
    { scene_order: 2, role: "showcase", treatment: "animate", duration_s: 4, on_screen_text: "Look sharp for the season", detail_kind: "offer", voiceover: "Sharp lines" },
    { scene_order: 3, role: "proof", treatment: "animate", duration_s: 1.5, on_screen_text: "1200 S Congress Ave", detail_kind: "address", voiceover: "" },
    { scene_order: 4, role: "cta", treatment: "end_card", duration_s: 3, on_screen_text: "Book now", detail_kind: "cta", voiceover: "See you soon" },
  ];
  it("shows the offer on the hook, corrects a mistagged line to none, and builds the end card from sources", () => {
    const d = detailsToDraw(scenes, src, DEFAULT_CAPTION_STYLE.details);
    expect(d.find((x) => x.scene_order === 1)).toMatchObject({ kinds: ["offer"], text: "$25 fades on Tuesdays" });
    expect(d.find((x) => x.scene_order === 2)).toBeUndefined(); // decorative line tagged offer: not drawn
    expect(d.find((x) => x.scene_order === 3)).toBeUndefined(); // under 2 s on screen
    expect(d.find((x) => x.scene_order === 4)!.text).toBe("Book online, link in bio\n1200 S Congress Ave\nTuesdays");
    expect(d.length).toBeLessThanOrEqual(LIMITS.maxDetailOverlays);
  });
  it("turning a detail off removes it", () => {
    const d = detailsToDraw(scenes, src, { offer: false, address: false, hours: true, cta: true });
    expect(d.find((x) => x.scene_order === 1)).toBeUndefined();
    expect(d.find((x) => x.scene_order === 4)!.text).toBe("Book online, link in bio\nTuesdays");
  });
  it("details_only draws no subtitles; captions mode draws v3 overlays and subtitles", () => {
    const only = planTexts(scenes, DEFAULT_CAPTION_STYLE, null, src);
    expect([...only.values()].flat().some((t) => t.kind === "subtitle")).toBe(false);
    expect([...only.values()].flat().every((t) => t.box.yFrac < 0.65)).toBe(true); // nothing in the lower area
    const caps = planTexts(scenes, normalizeCaptionStyle({ text_mode: "captions" }), null, src);
    expect(caps.get(1)!.map((t) => t.kind)).toEqual(["overlay", "subtitle"]);
    expect(caps.get(2)![0].lines.join(" ")).toBe("Look sharp for the season");
  });
});

describe("AM4-12 caption preferences", () => {
  const prefs = normalizeCaptionPrefs({ signature: "Walk-ins welcome", always_hashtags: "#atx, freshfades #atx", banned: "cheap, best in town" });
  it("appends the signature exactly once and merges hashtags with a cap", () => {
    const r = applyCaptionPrefs("Fresh fades all week. Walk-ins welcome", ["#barber", "#ATX", ...Array.from({ length: 20 }, (_, i) => `#t${i}`)], prefs);
    expect(r.caption.split("Walk-ins welcome").length - 1).toBe(1);
    expect(r.caption.endsWith("Walk-ins welcome")).toBe(true);
    expect(r.hashtags.slice(0, 2)).toEqual(["#atx", "#freshfades"]);
    expect(r.hashtags).toHaveLength(LIMITS.maxHashtags);
    expect(new Set(r.hashtags.map((h) => h.toLowerCase())).size).toBe(r.hashtags.length);
  });
  it("finds banned phrases and checks the 2,200 limit", () => {
    expect(findBanned("The BEST in town, not cheap!", prefs.banned)).toEqual(["cheap", "best in town"]);
    expect(findBanned("cheapest prices", prefs.banned)).toEqual([]); // whole words only
    expect(captionRuleFailures("x".repeat(2300), [], prefs)[0]).toMatch(/^length/);
    expect(captionRuleFailures("A cheap cut", [], prefs)[0]).toMatch(/^banned/);
  });
});

describe("AM4-14 brief facts and call to action", () => {
  const base = { booking_link: "", phone: "", address: "", cta_text: "" };
  it("derives one call to action per branch, with no time words", () => {
    expect(deriveCta({ ...base, booking_link: "https://x", phone: "512", address: "1 Main St, Austin" })).toBe("Book online, link in bio");
    expect(deriveCta({ ...base, phone: "(512) 555-0134", address: "1 Main St" })).toBe("Call (512) 555-0134");
    expect(deriveCta({ ...base, address: "1 Main St, Austin, TX" })).toBe("Visit us at 1 Main St");
    expect(deriveCta(base)).toBe("Visit us");
    expect(deriveCta({ ...base, booking_link: "https://x", cta_text: "Walk in today" })).toBe("Walk in today");
    for (const c of [deriveCta({ ...base, booking_link: "x" }), deriveCta(base)]) expect(c).not.toMatch(/today/i);
  });
  it("a service_showcase brief carries the service name and price", () => {
    const facts = buildTypedFacts(["service:Fade", "profile:booking_link"], { services: [{ name: "Fade", price: "30" }], promotions: [], calendar: [], booking_link: "https://b", address: "", extra_facts: "", hours: "" }, { conceptType: "service_showcase" });
    expect(facts).toEqual([{ ref: "service:Fade", kind: "service", text: "Fade: $30" }, { ref: "profile:booking_link", kind: "booking", text: "Book online: link in bio" }]);
  });
  it("an owner CTA override that states an unsupported price is rejected by the fact validator", () => {
    const sources = buildFactSources({ profile: { name: "X", business_type: "barbershop", audience: "", extra_facts: "", services: [{ name: "Fade", price: "30" }], address: "", booking_link: "" }, promotions: [], today: "2026-12-01" });
    expect(validateFacts([{ field: "cta", text: "Fades from $30" }], sources).ok).toBe(true);
    expect(validateFacts([{ field: "cta", text: "Fades only $19" }], sources).ok).toBe(false);
  });
});

describe("AM4-15 calendar", () => {
  it("resolves floating holidays correctly for three years", () => {
    const byId = (id: string) => BUILTIN_CALENDAR.find((b) => b.id === id)!;
    expect([2026, 2027, 2028].map((y) => resolveBuiltin(byId("mothers-day"), y).start)).toEqual(["2026-05-10", "2027-05-09", "2028-05-14"]);
    expect([2026, 2027, 2028].map((y) => resolveBuiltin(byId("thanksgiving"), y).start)).toEqual(["2026-11-26", "2027-11-25", "2028-11-23"]);
    expect([2026, 2027, 2028].map((y) => resolveBuiltin(byId("small-business-saturday"), y).start)).toEqual(["2026-11-28", "2027-11-27", "2028-11-25"]);
    expect([2026, 2027, 2028].map((y) => resolveBuiltin(byId("memorial-day"), y).start)).toEqual(["2026-05-25", "2027-05-31", "2028-05-29"]);
    expect(nthWeekday(2026, 9, 0, 1)).toBe("2026-09-07"); // Labor Day
  });
  const owner = (o: Partial<OwnerCalendarItem>): OwnerCalendarItem => ({ id: "cal_1", title: "Sidewalk sale", kind: "event", start_date: "2026-12-12", end_date: "2026-12-13", repeat_yearly: false, use_in_videos: true, lead_days: 7, notes: "", ...o });
  it("offers items inside their window and never a muted or expired one", () => {
    const at = (postDate: string, extra: Partial<Parameters<typeof activeCalendarItems>[0]> = {}) => activeCalendarItems({ businessType: "barbershop", mutedBuiltinIds: [], ownerItems: [owner({})], postDate, ...extra }).map((c) => c.id);
    expect(at("2026-12-05")).toContain("cal_1");
    expect(at("2026-12-04")).not.toContain("cal_1"); // before start - lead
    expect(at("2026-12-14")).not.toContain("cal_1"); // expired
    expect(at("2026-11-20")).toContain("b-thanksgiving");
    expect(at("2026-11-20", { mutedBuiltinIds: ["thanksgiving"] })).not.toContain("b-thanksgiving");
    expect(at("2026-10-25", { businessType: "dental clinic" })).not.toContain("b-halloween"); // tags fit the business type
    expect(activeCalendarItems({ businessType: "x", mutedBuiltinIds: [], ownerItems: [owner({ repeat_yearly: true, start_date: "2020-12-12", end_date: "2020-12-13" })], postDate: "2027-12-10" }).map((c) => c.start)).toContain("2027-12-12");
  });
  it("accepts a date that is in a calendar item and rejects one that is not", () => {
    const items = activeCalendarItems({ businessType: "barbershop", mutedBuiltinIds: [], ownerItems: [owner({})], postDate: "2026-12-08" });
    const sources = buildFactSources({ profile: { name: "", business_type: "", audience: "", extra_facts: "", services: [], address: "", booking_link: "" }, promotions: [], today: "2026-12-08", calendar: calendarFactTexts(items) });
    expect(validateFacts([{ field: "x", text: "Sidewalk sale Dec 12 and Dec 13" }], sources).ok).toBe(true);
    expect(validateFacts([{ field: "x", text: "Sidewalk sale Dec 19" }], sources).ok).toBe(false);
  });
  it("a closure lowers a visit-inviting concept but does not block it", () => {
    const cal = activeCalendarItems({ businessType: "barbershop", mutedBuiltinIds: [], ownerItems: [owner({ id: "cal_c", kind: "closure", title: "Closed for inventory", start_date: "2026-12-09", end_date: "2026-12-10" })], postDate: "2026-12-08" });
    expect(closureNear(cal, "2026-12-08")?.id).toBe("cal_c");
    const ctx = scoreCtx({ calendar: cal, postDate: "2026-12-08" });
    const welcome = scoreCandidate({ ...cand("welcome"), hook_idea: "x" }, ctx);
    const space = scoreCandidate({ ...cand("space_highlight"), hook_idea: "x" }, ctx);
    expect(welcome.closure_penalty).toBe(15);
    expect(space.total - welcome.total).toBeCloseTo(15, 5);
    expect(welcome.total).toBeGreaterThan(0);
  });
});

const prereq = (o: Partial<PrereqContext> = {}): PrereqContext => ({ hasPromotion: false, hasServices: true, hasBookingLink: false, hasAddress: false, calendar: [], photoAreas: ["storefront", "products", "interior_wide"], teamPhotosWithConsent: 0, ...o });
const cand = (type: string, extra: object = {}) => ({ concept_type: type, hook_idea: `hook for ${type}`, goal: "g", rationale: "r", facts_used: [] as string[], suggested_asset_ids: ["p1"], ...extra });
const scoreCtx = (o: Partial<ScoreContext> = {}): ScoreContext => ({
  recentTypes: [],
  rotationK: 4,
  recentHooks: [],
  calendar: [],
  promotions: [],
  postDate: "2026-12-08",
  nextPostDate: "2026-12-15",
  photoUsage: {},
  photoSuitability: { p1: "high" },
  feedback: {},
  factCount: () => 0,
  ...o,
});

describe("AM4-16 idea types and rotation", () => {
  it("offers only types whose prerequisites pass", () => {
    const t = eligibleTypes(prereq());
    for (const missing of ["offer", "booking_reminder", "team_intro", "event", "seasonal", "location_spotlight", "process"]) expect(t).not.toContain(missing);
    expect(typePrerequisite("team_intro", prereq({ teamPhotosWithConsent: 1 }))).toBeNull();
    expect(typePrerequisite("process", prereq({ photoAreas: ["workstation"] }))).toBeNull();
    expect(typePrerequisite("location_spotlight", prereq({ hasAddress: true, photoAreas: ["sign"] }))).toBeNull();
    expect(typePrerequisite("location_spotlight", prereq({ hasAddress: true, photoAreas: ["products"] }))).not.toBeNull();
    expect(typePrerequisite("offer", prereq({ hasPromotion: true }))).toBeNull();
  });
  it("penalizes recent types more the more recent they are", () => {
    expect(rotationWindow(10)).toBe(6);
    expect(rotationWindow(3)).toBe(2);
    expect(rotationFreshness("offer", ["welcome", "offer"], 4)).toBe(0.25);
    expect(rotationFreshness("offer", ["offer"], 4)).toBe(0);
    expect(rotationFreshness("offer", ["a", "b", "c", "d", "offer"], 4)).toBe(1);
  });
  it("counts the primary-photo cooldown in videos, not days", () => {
    expect(primaryPhotoBlocked("p1", ["p2", "p3", "p1"], 10)).toBe(true);
    expect(primaryPhotoBlocked("p1", ["p2", "p3", "p4", "p1"], 10)).toBe(false);
    expect(primaryPhotoBlocked("p1", ["p1"], 1)).toBe(false); // a single photo can always be used
  });
});

describe("AM4-17 scoring", () => {
  it("scores each factor with the weights in one place", () => {
    expect(Object.values(SCORE_WEIGHTS).reduce((a, b) => a + b, 0)).toBe(100);
    const fresh = scoreCandidate(cand("welcome"), scoreCtx());
    expect(fresh.rotation).toBe(30);
    expect(scoreCandidate(cand("welcome"), scoreCtx({ recentTypes: ["welcome"] })).rotation).toBe(0);
    expect(fresh.photo).toBe(20); // unused, high suitability
    expect(scoreCandidate(cand("welcome"), scoreCtx({ photoUsage: { p1: 3 } })).photo).toBeLessThan(20);
    expect(fresh.feedback).toBe(5); // no history: neutral
    expect(scoreCandidate(cand("welcome"), scoreCtx({ feedback: { welcome: { up: 4, down: 0 } } })).feedback).toBeGreaterThan(8);
    expect(scoreCandidate(cand("welcome"), scoreCtx({ factCount: () => 2 })).facts).toBe(10);
    expect(fresh.hook).toBe(5);
    expect(hookOverlap("open on the chair", ["Open on the chair!"])).toBe(1);
    expect(scoreCandidate(cand("welcome", { hook_idea: "open on the chair" }), scoreCtx({ recentHooks: ["open on the chair"] })).hook).toBe(0);
  });
  it("a time-critical item beats a higher-scoring generic idea", () => {
    const promo = { id: "pr1", end_date: "2026-12-10" };
    const a = { candidate: cand("welcome"), index: 0, score: scoreCandidate(cand("welcome"), scoreCtx({ promotions: [promo] })) };
    const b = { candidate: cand("offer", { facts_used: ["promotion:pr1"] }), index: 1, score: scoreCandidate(cand("offer", { facts_used: ["promotion:pr1"] }), scoreCtx({ promotions: [promo], recentTypes: ["offer"] })) };
    expect(b.score.time_critical).toBe(true);
    expect(a.score.total).toBeGreaterThan(b.score.total);
    expect(selectCandidate([a, b]).winner.index).toBe(1);
    expect(whyText(b.score)).toMatch(/time-critical/);
  });
  it("asks for a tie-break only when the top two are within 5 points", () => {
    const mk = (i: number, total: number) => ({ candidate: cand("welcome"), index: i, score: { ...scoreCandidate(cand("welcome"), scoreCtx()), total, time_critical: false } });
    expect(selectCandidate([mk(0, 70), mk(1, 66)]).tieBreak).not.toBeNull();
    expect(selectCandidate([mk(0, 70), mk(1, 60)]).tieBreak).toBeNull();
    expect(selectCandidate([mk(0, 60), mk(1, 70)]).winner.index).toBe(1);
  });
});

describe("AM4-8 visual QA rules", () => {
  it("fails, flags borderline and passes as specified", () => {
    expect(sceneVerdict({ fidelity: 2, issues: [] })).toBe("fail");
    expect(sceneVerdict({ fidelity: 5, issues: ["watermark"] })).toBe("fail");
    expect(sceneVerdict({ fidelity: 4, issues: ["hand_artifacts"] })).toBe("pass");
    expect(videoVerdict([{ scene_order: 1, fidelity: 5, issues: [] }, { scene_order: 2, fidelity: 2, issues: [] }])).toMatchObject({ verdict: "fail", failedScenes: [2] });
    expect(videoVerdict([{ scene_order: 1, fidelity: 5, issues: [] }, { scene_order: 2, fidelity: 3, issues: [] }]).verdict).toBe("borderline");
    expect(videoVerdict([{ scene_order: 1, fidelity: 4, issues: [] }, { scene_order: 2, fidelity: 4, issues: [] }, { scene_order: 3, fidelity: 4, issues: [] }]).verdict).toBe("pass");
    expect(videoVerdict([]).verdict).toBe("borderline");
  });
});

describe("Vercel defaults", () => {
  it("derives the Supabase URL from a pooler or direct DATABASE_URL, and the app URL from Vercel", async () => {
    const { supabaseProjectUrl } = await import("@/lib/server/storage");
    const ref = "szrljexchtrggcxpgzem";
    expect(supabaseProjectUrl({ DATABASE_URL: `postgresql://postgres.${ref}:pw@aws-0-us-east-1.pooler.supabase.com:6543/postgres` } as unknown as NodeJS.ProcessEnv)).toBe(`https://${ref}.supabase.co`);
    expect(supabaseProjectUrl({ DATABASE_URL: `postgresql://postgres:pw@db.${ref}.supabase.co:5432/postgres` } as unknown as NodeJS.ProcessEnv)).toBe(`https://${ref}.supabase.co`);
    expect(supabaseProjectUrl({ SUPABASE_URL: "https://abc.supabase.co/rest/v1/", DATABASE_URL: "" } as unknown as NodeJS.ProcessEnv)).toBe("https://abc.supabase.co");
    expect(supabaseProjectUrl({ DATABASE_URL: "postgresql://u:p@localhost/db" } as unknown as NodeJS.ProcessEnv)).toBeNull();
    const { config } = await import("@/lib/server/config");
    const saved = { ...process.env };
    try {
      delete process.env.APP_URL;
      process.env.VERCEL_PROJECT_PRODUCTION_URL = "03-baxa-rample.vercel.app";
      process.env.VERCEL = "1";
      delete process.env.RUN_WORKER_IN_PROCESS;
      expect(config.appUrl).toBe("https://03-baxa-rample.vercel.app");
      expect(config.workerInProcess).toBe(false);
    } finally {
      process.env = saved;
    }
  });
});
