// Deterministic stand-in for Claude, used when no ANTHROPIC_API_KEY is set
// (AI_MODE=mock). It follows the same rules as the live prompts, so the whole
// pipeline can be developed and tested without spending anything.
import { normalizeHook } from "../../core/automation-rules";
import { extractFacts } from "../../core/facts";
import { rankModels, ruleConfidence } from "../../core/router-rules";
import type { ConceptDraft, PhotoTags, SceneDraft, StoryboardDraft } from "../../core/schemas";
import { AREAS, CONCEPT_TYPES, maxWordsFor, type Area } from "./mock-helpers";
import type { Ai, AssetSummary } from "./index";

const KEYWORDS: [RegExp, Area][] = [
  [/storefront|front|exterior|outside|street/, "storefront"],
  [/sign|logo/, "sign"],
  [/interior|inside|wide|room|studio/, "interior_wide"],
  [/chair|station|counter|bench|desk|mat|workbench/, "workstation"],
  [/product|shelf|shelves|bottle|stock/, "products"],
  [/finished|result|cake|haircut|bouquet|plate|after/, "finished_work"],
  [/wash|sink|basin/, "wash_station"],
  [/wait|lobby|sofa|couch/, "waiting_area"],
  [/reception|desk-front|checkout|register/, "reception"],
  [/team|staff|crew/, "team"],
  [/detail|tool|close|texture/, "detail"],
];

function hash(s: string): number {
  let h = 2166136261;
  for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  return h;
}

function words(s: string, n: number): string {
  return s.trim().split(/\s+/).slice(0, n).join(" ");
}

function pickAsset(assets: AssetSummary[], prefer: string[], used: Set<string>, animatable = false): AssetSummary | undefined {
  const free = assets.filter((a) => !used.has(a.id));
  const ok = (a: AssetSummary) => !animatable || a.animation_suitability === "high" || a.animation_suitability === "medium";
  for (const area of prefer) {
    const hit = free.find((a) => a.area === area && ok(a));
    if (hit) return hit;
  }
  return free.find(ok) ?? free[0] ?? assets[0];
}

function motionFor(a: AssetSummary): string {
  if (a.motion_tags.includes("steam_or_smoke")) return `Gentle steam drifts up near the ${a.subject || a.area}, slow camera push in.`;
  if (a.motion_tags.includes("hands_motion")) return `Hands work calmly at the ${a.subject || a.area}, seen over the shoulder, slow camera push in.`;
  if (a.motion_tags.includes("light_change")) return `Soft light shifts across the ${a.subject || a.area}, subtle camera drift.`;
  return `Slow camera push toward the ${a.subject || a.area}, gentle natural motion.`;
}

function offerOverlay(offer: string): string {
  if (offer.length <= 90) return offer;
  const facts = extractFacts(offer).map((f) => f.raw);
  return `${facts.join(" ")} ${offer}`.slice(0, 90).trim();
}

function buildStoryboard(brief: { offer: string | null; call_to_action: string; goal: string }, businessName: string, services: { name: string }[], assets: AssetSummary[], suggested: string[] = []): StoryboardDraft {
  const used = new Set<string>();
  const take = (prefer: string[], animatable = false) => {
    const a = pickAsset(assets, prefer, used, animatable)!;
    used.add(a.id);
    return a;
  };
  const preferred = assets.find((a) => a.id === suggested[0]);
  if (preferred) used.add(preferred.id);
  const hookA = preferred ?? take(["workstation", "finished_work", "products", "interior_wide", "detail"], true);
  const showA = take(["products", "finished_work", "detail", "interior_wide", "workstation"]);
  const proofA = take(["interior_wide", "waiting_area", "team", "reception", "workstation", "wash_station"]);
  const ctaA = take(["storefront", "sign", "reception", "interior_wide"]);
  const hookVo = brief.offer ? words(brief.offer, maxWordsFor(3)) : `Step inside ${words(businessName, 4)}.`;
  const svc = services[0]?.name;
  const scenes: SceneDraft[] = [
    {
      role: "hook",
      duration_s: 3,
      background_asset_id: hookA.id,
      treatment: "animate",
      shot_type: hookA.area === "workstation" ? "over_the_shoulder" : hookA.area === "interior_wide" ? "wide" : "close_up",
      motion_prompt: motionFor(hookA),
      subject_description: hookA.subject || null,
      voiceover: hookVo,
      on_screen_text: brief.offer ? offerOverlay(brief.offer) : words(businessName, 8).slice(0, 90),
    },
    {
      role: "showcase",
      duration_s: 4,
      background_asset_id: showA.id,
      treatment: "animate",
      shot_type: showA.area === "products" ? "product" : "detail",
      motion_prompt: motionFor(showA),
      subject_description: showA.subject || null,
      voiceover: svc ? `${words(svc, 4)}, done with care.` : "Made with care, every time.",
      on_screen_text: svc ? svc.slice(0, 90) : "Made with care",
    },
    {
      role: "proof",
      duration_s: 3,
      background_asset_id: proofA.id,
      treatment: "animate",
      shot_type: "wide",
      motion_prompt: motionFor(proofA),
      subject_description: proofA.subject || null,
      voiceover: "Real work, right here.",
      on_screen_text: "",
    },
    {
      role: "cta",
      duration_s: 3,
      background_asset_id: ctaA.id,
      treatment: "end_card",
      shot_type: "wide",
      motion_prompt: motionFor(ctaA),
      subject_description: null,
      voiceover: "Book your visit today.",
      on_screen_text: (brief.call_to_action || "Book now").slice(0, 90),
    },
  ];
  return { title: brief.offer ? offerOverlay(brief.offer).slice(0, 60) : brief.goal.slice(0, 60), music_mood: "upbeat", rationale: "Hook leads with the offer or strongest visual, then showcase, proof, and a clear call to action.", scenes };
}

export const mockAi: Ai = {
  async tagPhoto({ filename }): Promise<PhotoTags> {
    const name = filename.toLowerCase();
    const area = KEYWORDS.find(([re]) => re.test(name))?.[1] ?? AREAS[hash(name) % AREAS.length];
    const motion: PhotoTags["motion_tags"] =
      area === "workstation" ? ["hands_motion", "camera_push"] : area === "storefront" || area === "sign" ? ["light_change"] : area === "products" ? ["camera_push", "parallax"] : ["camera_push"];
    return {
      area,
      angle: area === "interior_wide" || area === "storefront" ? "wide" : area === "workstation" ? "over_the_shoulder" : "close_up",
      subject: area.replace(/_/g, " "),
      people_visible: area === "team",
      faces_visible: area === "team",
      text_visible: area === "sign",
      quality_issues: [],
      animation_suitability: area === "sign" ? "medium" : "high",
      motion_tags: motion,
    };
  },
  async improveBrief({ prompt, business, clarifyingAnswer }) {
    const facts = extractFacts(prompt);
    const isOffer = facts.some((f) => f.kind === "price" || f.kind === "percent");
    const hasDate = facts.some((f) => f.kind === "date");
    return {
      brief: {
        goal: isOffer ? `Promote: ${prompt.trim()}` : `Show off ${business.name || "the business"}: ${prompt.trim()}`,
        offer: isOffer ? prompt.trim() : null,
        audience: business.audience || "local customers",
        tone: business.tone || "friendly",
        platform: "instagram_reels",
        target_length_s: 13,
        hook_idea: isOffer ? "Open on the strongest photo with the offer in text" : "Open on the most striking photo",
        must_include_facts: facts.map((f) => f.raw),
        call_to_action: business.booking_link ? "Book online today" : "Visit us today",
      },
      clarifying_question: isOffer && !hasDate && !clarifyingAnswer ? "Does this offer have an end date?" : null,
    };
  },
  async draftStoryboard({ brief, business, assets, suggestedAssetIds }) {
    return buildStoryboard(brief, business.name, business.services, assets, suggestedAssetIds);
  },
  async reviseStoryboard({ current, instruction }) {
    const next: StoryboardDraft = JSON.parse(JSON.stringify(current));
    let note = `Applied: ${instruction.slice(0, 80)}`;
    const text = instruction.match(/(?:hook )?text (?:to|:)\s*"?([^"]+)"?\s*$/i);
    const vo = instruction.match(/voiceover (?:to|:)\s*"?([^"]+)"?\s*$/i);
    if (text) next.scenes[0].on_screen_text = text[1].trim().slice(0, 90);
    else if (vo) next.scenes[0].voiceover = vo[1].trim();
    else if (/shorter/i.test(instruction)) {
      next.scenes = next.scenes.map((s, i) => (i > 0 && s.duration_s > 2 ? { ...s, duration_s: s.duration_s - 1, voiceover: words(s.voiceover, maxWordsFor(s.duration_s - 1)) } : s));
      note = "Shortened the scenes after the hook by one second each.";
    } else if (/longer/i.test(instruction)) {
      next.scenes = next.scenes.map((s, i) => (i > 0 && s.duration_s < 7 ? { ...s, duration_s: s.duration_s + 1 } : s));
      note = "Lengthened the scenes after the hook by one second each.";
    } else note = `No structural change for: ${instruction.slice(0, 80)}`;
    return { ...next, change_note: note };
  },
  async route({ scenes, models }) {
    return {
      decisions: scenes.map((s) => {
        const ranked = rankModels({ scene_order: s.scene_order, duration_s: s.duration_s, shot_type: s.shot_type, treatment: "animate", tags: s.tags }, models);
        const pick = ranked[0];
        if (!pick) return { scene_order: s.scene_order, model_id: null, reason: "No usable model passes the hard constraints for this scene.", fallback: [], confidence: "low" as const, model_prompt: s.motion_prompt };
        const matched = s.tags.filter((t) => pick.best_for.includes(t));
        return {
          scene_order: s.scene_order,
          model_id: pick.model_id,
          reason: `${pick.display_name} fits ${matched.length ? matched.join(", ") : "this shot"} at ${pick.resolution}${s.tags.some((t) => pick.avoid_for.includes(t)) ? ", with a known weakness for this scene" : ""}.`,
          fallback: ranked.slice(1, 3).map((m) => m.model_id),
          confidence: ruleConfidence(pick, s.tags),
          model_prompt: s.motion_prompt,
        };
      }),
    };
  },
  async concepts({ count, business, assets, history, steer, assetUsage }) {
    const recentTypes = new Set(history.map((h) => h.concept_type));
    const recentPrimaries = new Set(history.map((h) => h.primary_asset_id));
    const recentHooks = new Set(history.map((h) => normalizeHook(h.hook)));
    const types = CONCEPT_TYPES.filter((t) => {
      if (t === "offer") return business.promotions.length > 0;
      if (t === "service_showcase") return business.services.length > 0;
      if (t === "booking_reminder") return Boolean(business.booking_link);
      return true;
    }).filter((t) => steer || !recentTypes.has(t));
    const byUsage = [...assets].sort((a, b) => (assetUsage[a.id] ?? 0) - (assetUsage[b.id] ?? 0) || a.id.localeCompare(b.id)).filter((a) => !recentPrimaries.has(a.id));
    const out: ConceptDraft[] = [];
    for (let i = 0; out.length < count && i < Math.max(types.length, count) && byUsage.length > 0; i++) {
      const type = types.length ? types[i % types.length] : "space_highlight";
      const primary = byUsage[i % byUsage.length];
      if (recentHooks.has(normalizeHook(`Open on the ${primary.area?.replace(/_/g, " ") ?? "photo"} (${primary.id.slice(-6)})${type === "offer" ? " with the offer in text" : ""}${steer ? ` about ${words(steer.direction, 8)}` : ""}`))) continue;
      const others = byUsage.filter((a) => a.id !== primary.id).slice(0, 3);
      const promo = business.promotions[0];
      const topic = steer ? ` about ${words(steer.direction, 8)}` : "";
      const facts: string[] =
        type === "offer" && promo ? [`promotion:${promo.id}`] : type === "service_showcase" ? [`service:${business.services[0].name}`] : type === "booking_reminder" ? ["profile:booking_link"] : [];
      out.push({
        concept_type: type,
        goal:
          type === "offer" ? `Drive bookings for: ${promo.offer_text}` : type === "service_showcase" ? `Show off ${business.services[0].name}${topic}` : type === "space_highlight" ? `Highlight the space${topic}` : type === "welcome" ? `Welcome new clients${topic}` : `Remind followers to book${topic}`,
        hook_idea: `Open on the ${primary.area?.replace(/_/g, " ") ?? "photo"} (${primary.id.slice(-6)})${type === "offer" ? " with the offer in text" : ""}${topic}`,
        rationale: type === "offer" ? "An active promotion exists and this photo was used least." : "No repeat of recent concept types, and this photo was used least.",
        facts_used: facts,
        suggested_asset_ids: [primary.id, ...others.map((a) => a.id)],
        platform: "instagram_reels",
        target_length_s: 13,
        tone: business.tone || "friendly",
      });
    }
    return out;
  },
  async caption({ brief, business }) {
    const lead = brief.offer ?? brief.goal.replace(/^Show off [^:]*: /, "");
    const tag = (business.business_type || "local").toLowerCase().replace(/[^a-z0-9]/g, "");
    return {
      caption: `${lead.slice(0, 200)}${business.name ? ` at ${business.name}` : ""}. ${brief.call_to_action}.`,
      hashtags: [`#${tag || "local"}`, "#smallbusiness", "#shoplocal"],
    };
  },
};
