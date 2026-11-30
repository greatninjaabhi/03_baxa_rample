import { describe, expect, it } from "vitest";
import { buildFactSources, extractFacts, isPromotionValid, validateFacts, type ProfileLike, type PromotionLike } from "@/lib/core/facts";
import { normalizeScenes, validateStoryboard } from "@/lib/core/storyboard-rules";
import type { SceneDraft } from "@/lib/core/schemas";
import { billedDuration, rankModels, validatePick, usableByRule, type RegistryModel } from "@/lib/core/router-rules";
import { canApprove, canEdit, nextAutomaticAttempt, canSendBack } from "@/lib/core/pipeline-rules";
import { libraryStatus, runEligibility, technicalCheck, varietyViolations } from "@/lib/core/automation-rules";
import { sceneRouterTags } from "@/lib/core/vocab";

const profile: ProfileLike = {
  name: "Fresh Fades",
  business_type: "barbershop",
  audience: "local men",
  extra_facts: "Open until 7pm on weekdays.",
  services: [{ name: "Fade", price: "30" }],
  address: "12 Main St",
  booking_link: "https://book.example/fresh",
};
const promo: PromotionLike = {
  id: "p1",
  offer_text: "$25 fades on Tuesdays",
  price: "25",
  valid_days: ["tuesday"],
  start_date: "2026-11-01",
  end_date: "2026-11-30",
  status: "active",
};

describe("fact extraction", () => {
  it("extracts prices, percents, weekdays, times, dates", () => {
    const f = extractFacts("$25 Tuesday fades, 20% off after 3pm until Nov 30 or 12/1. Half-price at noon on 2026-12-05. 15 dollars");
    const k = f.map((x) => `${x.kind}:${x.value}`);
    expect(k).toEqual(
      expect.arrayContaining(["price:2500", "weekday:tuesday", "percent:20", "time:900", "date:11-30", "date:12-01", "percent:50", "time:720", "date:12-05", "price:1500"]),
    );
  });
  it("does not treat words as facts", () => {
    expect(extractFacts("I am here at the shop. May we help? 24/7 service")).toEqual([]);
  });
  it("normalizes equivalent prices", () => {
    expect(extractFacts("$25.00")[0].value).toBe(extractFacts("$25")[0].value);
  });
});

describe("fact validator", () => {
  const sources = buildFactSources({ profile, promotions: [promo], today: "2026-11-17" });
  it("accepts facts from the profile and active promotions", () => {
    const r = validateFacts([{ field: "voiceover", text: "$25 fades every Tuesday, regular $30, open until 7pm. Ends Nov 30." }], sources);
    expect(r.ok).toBe(true);
  });
  it("rejects invented facts", () => {
    const r = validateFacts([{ field: "caption", text: "20% off this Friday at 9am" }], sources);
    expect(r.ok).toBe(false);
    expect(r.unsupported.map((u) => u.kind).sort()).toEqual(["percent", "time", "weekday"]);
  });
  it("ignores expired promotions", () => {
    const expired = { ...promo, end_date: "2026-11-10" };
    expect(isPromotionValid(expired, "2026-11-17")).toBe(false);
    const s = buildFactSources({ profile, promotions: [expired], today: "2026-11-17" });
    expect(validateFacts([{ field: "x", text: "$25 Tuesday" }], s).ok).toBe(false);
  });
  it("accepts the owner's prompt in Manual Mode", () => {
    const s = buildFactSources({ profile, promotions: [], today: "2026-11-17", ownerPrompt: "Half-price pastries after 3pm" });
    expect(validateFacts([{ field: "x", text: "50% off pastries after 3 p.m." }], s).ok).toBe(true);
  });
});

const assets = ["a1", "a2", "a3", "a4"].map((id) => ({ id, eligible: true }));
const scene = (o: Partial<SceneDraft>): SceneDraft => ({
  role: "showcase",
  duration_s: 3,
  background_asset_id: "a1",
  treatment: "animate",
  shot_type: "wide",
  motion_prompt: "Steam drifts slowly while the camera glides forward",
  subject_description: null,
  voiceover: "",
  on_screen_text: "",
  ...o,
});

describe("storyboard rules", () => {
  const good = [
    scene({ role: "hook", duration_s: 3, on_screen_text: "$25 fades Tuesday", treatment: "animate", motion_prompt: "Slow push in on the chair", shot_type: "over_the_shoulder" }),
    scene({ duration_s: 4, background_asset_id: "a2" }),
    scene({ role: "proof", duration_s: 3, background_asset_id: "a3" }),
    scene({ role: "cta", duration_s: 3, background_asset_id: "a4", treatment: "end_card", on_screen_text: "Book now" }),
  ];
  it("turns any non-animated scene into an AI-animated one", () => {
    const legacy = normalizeScenes([{ ...scene({}), treatment: "still_motion" as unknown as SceneDraft["treatment"] }]);
    expect(legacy[0].treatment).toBe("animate");
  });
  it("accepts a valid storyboard and adds the keep-background instruction", () => {
    const n = normalizeScenes(good);
    expect(n[0].motion_prompt).toMatch(/background/);
    const r = validateStoryboard(n, { assets, brief: { offer: "$25 fades on Tuesdays" } });
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
  });
  it("enforces hard limits", () => {
    const bad = [
      scene({ role: "showcase", duration_s: 4 }),
      scene({ duration_s: 9, on_screen_text: "x".repeat(91), voiceover: "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty twenty-one twenty-two twenty-three twenty-four twenty-five twenty-six a b c d e f" }),
      scene({ treatment: "end_card" }),
      scene({ treatment: "end_card", background_asset_id: "zzz", motion_prompt: "" }),
    ];
    const r = validateStoryboard(bad, { assets });
    const all = r.errors.join(" | ");
    expect(all).toMatch(/Scene 1 must be the hook/);
    expect(all).toMatch(/1 to 8s/);
    expect(all).toMatch(/90/);
    expect(all).toMatch(/words/);
    expect(all).toMatch(/end card must be last/);
    expect(all).toMatch(/Scene 4 has no motion prompt; every scene is an AI-animated clip/);
    expect(all).toMatch(/at most one/);
    expect(all).toMatch(/unknown photo/);
  });
  it("requires the hook to lead with the offer", () => {
    const n = normalizeScenes([{ ...good[0], on_screen_text: "Fresh look" }, ...good.slice(1)]);
    const r = validateStoryboard(n, { assets, brief: { offer: "$25 fades on Tuesdays" } });
    expect(r.errors.join()).toMatch(/lead with the offer/);
  });
  it("rejects motion prompts that ask for text", () => {
    const n = normalizeScenes([{ ...good[0], motion_prompt: "Show the price text $25 on the mirror" }, ...good.slice(1)]);
    expect(validateStoryboard(n, { assets, brief: null }).errors.join()).toMatch(/text, prices, or logos/);
  });
  it("warns outside 10 to 15 seconds", () => {
    const r = validateStoryboard(normalizeScenes([good[0], scene({ duration_s: 3 }), good[3]]), { assets, brief: null });
    expect(r.errors).toEqual([]);
    expect(r.warnings.join()).toMatch(/target/);
  });
});

const model = (o: Partial<RegistryModel>): RegistryModel => ({
  model_id: "m",
  provider: "pika",
  display_name: "M",
  endpoint: "/x",
  status: "usable",
  status_reason: "",
  enabled: true,
  pros: "",
  cons: "",
  best_for: [],
  avoid_for: [],
  start_image_support: true,
  min_duration: 5,
  max_duration: 10,
  allowed_durations: [5, 10],
  aspect_ratios: ["9:16"],
  resolution: "720p",
  quality_tier: 2,
  cost_per_second: 1,
  latency_s: 60,
  prompt_guidelines: "",
  request_config: {},
  evaluated_on: null,
  evaluator: null,
  registry_version: 1,
  ...o,
});

describe("router rules", () => {
  const models = [
    model({ model_id: "cheap", cost_per_second: 0.1, best_for: ["hands with tools"] }),
    model({ model_id: "hq", resolution: "1080p", quality_tier: 4, cost_per_second: 9, best_for: ["hands with tools"] }),
    model({ model_id: "noimg", start_image_support: false, best_for: ["hands with tools", "camera push"] }),
    model({ model_id: "off", enabled: false, best_for: ["hands with tools", "camera push"] }),
    model({ model_id: "bad", status: "not_usable" }),
    model({ model_id: "avoid", avoid_for: ["hands with tools"], resolution: "4k" }),
  ];
  const s = { scene_order: 1, duration_s: 3, shot_type: "close_up", treatment: "animate", tags: ["hands with tools"] };
  it("ranks by hard constraints, fit, then quality, not cost", () => {
    expect(rankModels(s, models).map((m) => m.model_id)).toEqual(["hq", "cheap", "avoid"]);
  });
  it("validates picks", () => {
    expect(validatePick("hq", s, models).ok).toBe(true);
    expect(validatePick("noimg", s, models).ok).toBe(false);
    expect(validatePick("off", s, models).ok).toBe(false);
    expect(validatePick("bad", s, models).ok).toBe(false);
    expect(validatePick("nope", s, models).ok).toBe(false);
    expect(validatePick("hq", { duration_s: 12 }, models).ok).toBe(false);
  });
  it("bills the shortest allowed duration that covers the scene", () => {
    expect(billedDuration(models[0], 3)).toBe(5);
    expect(billedDuration(models[0], 7)).toBe(10);
  });
  it("encodes the usable rule", () => {
    expect(usableByRule(true, [{ scene: 1, fidelity: 4, realism: 3, motion: 3, artifacts: 3 }, { scene: 2, fidelity: 5, realism: 3, motion: 3, artifacts: 3 }])).toBe(true);
    expect(usableByRule(false, [{ scene: 1, fidelity: 5, realism: 5, motion: 5, artifacts: 5 }])).toBe(false);
  });
  it("derives scene tags", () => {
    expect(sceneRouterTags({ shotType: "over_the_shoulder", area: "workstation", subjectDescription: "barber hands with clippers" })).toEqual(
      expect.arrayContaining(["back-of-person", "hands with tools"]),
    );
  });
});

describe("pipeline rules", () => {
  const now = new Date("2026-11-17T12:00:00Z");
  it("retries provider failures on the fallback, then sends to a person", () => {
    const sc = { model_id: "a", fallback_model_ids: ["b", "c"] };
    expect(nextAutomaticAttempt(sc, [])).toEqual({ model_id: "a", attempt_number: 1 });
    expect(nextAutomaticAttempt(sc, [{ attempt_number: 1, model_id: "a", status: "failed", failure_kind: "provider" }])).toEqual({ model_id: "b", attempt_number: 2 });
    const r = nextAutomaticAttempt(sc, [
      { attempt_number: 1, model_id: "a", status: "failed", failure_kind: "provider" },
      { attempt_number: 2, model_id: "b", status: "failed", failure_kind: "provider" },
    ]);
    expect(r).toMatchObject({ needsReview: true });
    expect(nextAutomaticAttempt(sc, [{ attempt_number: 1, model_id: "a", status: "submitted", failure_kind: null }])).toBeNull();
    expect(canSendBack(2, "c", "b").ok).toBe(true);
    expect(canSendBack(3, "c", "b").ok).toBe(false);
    expect(canSendBack(1, "b", "b").ok).toBe(false);
  });
  it("locks editing and approves only the latest version", () => {
    expect(canEdit({ state: "rendering" }).ok).toBe(false);
    expect(canEdit({ state: "in_review" }).ok).toBe(false);
    expect(canEdit({ state: "draft" }).ok).toBe(true);
    expect(canApprove({ version: 1, state: "draft" }, 2).ok).toBe(false);
    expect(canApprove({ version: 2, state: "revised" }, 2).ok).toBe(true);
    expect(canApprove({ version: 2, state: "rendering" }, 2).ok).toBe(false);
  });
});

describe("automation rules", () => {
  const a = (id: string, area: string, extra: object = {}) => ({ id, area, tag_status: "tagged", low_res: false, bad_orientation: false, customer_face: false, consent: false, animation_suitability: "high", ...extra });
  it("requires 6 eligible photos over 4 areas", () => {
    const lib = [a("1", "storefront"), a("2", "sign"), a("3", "interior_wide"), a("4", "workstation"), a("5", "workstation"), a("6", "products", { low_res: true })];
    expect(libraryStatus(lib).meetsMinimum).toBe(false);
    expect(libraryStatus([...lib, a("7", "products")]).meetsMinimum).toBe(true);
    expect(libraryStatus([...lib, a("7", "finished_work", { customer_face: true })]).meetsMinimum).toBe(false);
  });
  it("enforces variety within 14 days", () => {
    const now = new Date("2026-11-17");
    const hist = [{ concept_type: "offer", hook: "Open on the chair!", primary_asset_id: "x", created_at: "2026-11-10" }];
    expect(varietyViolations({ concept_type: "offer", hook: "open on the chair", primary_asset_id: "x" }, hist, { now, steerActive: false })).toHaveLength(3);
    expect(varietyViolations({ concept_type: "offer", hook: "new", primary_asset_id: "y" }, hist, { now, steerActive: true })).toHaveLength(0);
    expect(varietyViolations({ concept_type: "offer", hook: "open on the chair", primary_asset_id: "x" }, [{ ...hist[0], created_at: "2026-10-01" }], { now, steerActive: false })).toHaveLength(0);
  });
  it("checks run eligibility", () => {
    const base = { setting: "review_first" as const, consentSetting: "review_first", paused: false, libraryOk: true, connectionOk: true, runsThisWeek: 0, weeklyCap: 1, hoursSinceLastAutoPost: null };
    expect(runEligibility(base).eligible).toBe(true);
    expect(runEligibility({ ...base, consentSetting: null }).reasons[0].code).toBe("no_consent");
    expect(runEligibility({ ...base, consentSetting: "auto_post" }).eligible).toBe(true);
    expect(runEligibility({ ...base, setting: "auto_post", consentSetting: "review_first" }).eligible).toBe(false);
    expect(runEligibility({ ...base, paused: true, connectionOk: false }).reasons.map((r) => r.code)).toEqual(["paused", "connection"]);
    expect(runEligibility({ ...base, hoursSinceLastAutoPost: 3 }).eligible).toBe(false);
  });
  it("runs technical checks", () => {
    expect(technicalCheck({ durationS: 12.1, width: 1080, height: 1920, hasAudio: true }, 12).passed).toBe(true);
    expect(technicalCheck({ durationS: 10, width: 720, height: 1280, hasAudio: false }, 12).failures).toHaveLength(3);
  });
});
