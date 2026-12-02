// Deterministic stand-in for Claude, used when no ANTHROPIC_API_KEY is set
// (AI_MODE=mock). It follows the same rules as the live prompts, so the whole
// pipeline can be developed and tested without spending anything.
import { normalizeHook } from "../../core/automation-rules";
import { extractFacts } from "../../core/facts";
import { rankModels, ruleConfidence } from "../../core/router-rules";
import type { ConceptDraft, PhotoTags, SceneDraft, StoryboardDraft } from "../../core/schemas";
import { AREAS, CONCEPT_TYPES, maxWordsFor, type Area } from "./mock-helpers";
import type { EditPlan, TieBreak, VisualQa } from "../../core/schemas";
import type { Ai, AssetSummary, QaSceneInput } from "./index";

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
      detail_kind: brief.offer ? "offer" : "none",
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
      detail_kind: "none",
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
      detail_kind: "none",
    },
    {
      role: "cta",
      duration_s: 3,
      background_asset_id: ctaA.id,
      treatment: "end_card",
      shot_type: "wide",
      motion_prompt: motionFor(ctaA),
      subject_description: null,
      voiceover: "See you soon.",
      on_screen_text: (brief.call_to_action || "Visit us").slice(0, 90),
      detail_kind: "cta",
    },
  ];
  return { title: brief.offer ? offerOverlay(brief.offer).slice(0, 60) : brief.goal.slice(0, 60), music_mood: "upbeat", rationale: "Hook leads with the offer or strongest visual, then showcase, proof, and a clear call to action.", scenes };
}

/** Test hooks: stub the vision check and the tie-break (AM4-8, AM4-17 acceptance tests). */
export const mockHooks: {
  visualQa: ((scenes: QaSceneInput[]) => Promise<VisualQa> | VisualQa) | null;
  tieBreak: ((input: Parameters<Ai["tieBreak"]>[0]) => Promise<TieBreak> | TieBreak) | null;
  caption: ((input: Parameters<Ai["caption"]>[0]) => Promise<{ caption: string; hashtags: string[] }> | { caption: string; hashtags: string[] }) | null;
  concepts: ((input: Parameters<Ai["concepts"]>[0]) => Promise<ConceptDraft[]> | ConceptDraft[]) | null;
} = { visualQa: null, tieBreak: null, caption: null, concepts: null };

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
        call_to_action: business.booking_link ? "Book online, link in bio" : business.phone ? `Call ${business.phone}` : "Visit us",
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
  async concepts(input) {
    if (mockHooks.concepts) return mockHooks.concepts(input);
    const { count, business, assets, history, steer, assetUsage, allowedTypes, calendar, recentTypes, postDate } = input;
    const recentPrimaries = new Set(history.slice(0, 3).map((h) => h.primary_asset_id));
    const recentHooks = new Set(history.map((h) => normalizeHook(h.hook)));
    // Prefer types not used recently (rotation), then the rest.
    const allowed = CONCEPT_TYPES.filter((t) => allowedTypes.includes(t));
    const ordered = [...allowed.filter((t) => !recentTypes.includes(t)), ...[...allowed.filter((t) => recentTypes.includes(t))].sort((a, b) => recentTypes.indexOf(b) - recentTypes.indexOf(a))];
    const byUsage = [...assets].sort((a, b) => (assetUsage[a.id] ?? 0) - (assetUsage[b.id] ?? 0) || a.id.localeCompare(b.id));
    const fresh = byUsage.filter((a) => !recentPrimaries.has(a.id));
    const pool = fresh.length ? fresh : byUsage;
    const AREA_FOR: Partial<Record<string, string[]>> = {
      team_intro: ["team"],
      process: ["workstation", "wash_station", "finished_work"],
      location_spotlight: ["storefront", "sign", "interior_wide"],
    };
    const out: ConceptDraft[] = [];
    const holiday = calendar.find((c) => c.kind === "holiday" || c.kind === "owner_holiday") ?? calendar.find((c) => c.kind === "season");
    const event = calendar.find((c) => c.kind === "event");
    for (let i = 0; out.length < count && i < ordered.length * 2 && pool.length > 0; i++) {
      const type = ordered[i % ordered.length] ?? "space_highlight";
      if (out.some((o) => o.concept_type === type) && out.length < ordered.length) continue;
      const need = AREA_FOR[type];
      const primary = (need ? pool.find((a) => need.includes(a.area ?? "")) ?? byUsage.find((a) => need.includes(a.area ?? "")) : pool[(i + postDate.length) % pool.length]) ?? pool[0];
      const others = byUsage.filter((a) => a.id !== primary.id).slice(0, 3);
      const promo = business.promotions[0];
      const topic = steer ? ` about ${words(steer.direction, 8)}` : "";
      const cal = type === "seasonal" ? holiday : type === "event" ? event : undefined;
      const facts: string[] =
        type === "offer" && promo ? [`promotion:${promo.id}`]
        : type === "service_showcase" ? [`service:${business.services[0].name}`]
        : type === "booking_reminder" ? ["profile:booking_link"]
        : type === "location_spotlight" ? ["profile:address"]
        : cal ? [`calendar:${cal.id}`]
        : [];
      const label = type.replace(/_/g, " ");
      const hook = `${label[0].toUpperCase()}${label.slice(1)}: open on the ${primary.area?.replace(/_/g, " ") ?? "photo"} (${primary.id.slice(-6)})${cal ? ` for ${cal.name}` : ""}${type === "offer" ? " with the offer in text" : ""}${topic}`;
      if (recentHooks.has(normalizeHook(hook))) continue;
      out.push({
        concept_type: type,
        goal:
          type === "offer" ? `Drive bookings for: ${promo.offer_text}`
          : type === "service_showcase" ? `Show off ${business.services[0].name}${topic}`
          : type === "space_highlight" ? `Highlight the space${topic}`
          : type === "welcome" ? `Welcome new clients${topic}`
          : type === "booking_reminder" ? `Remind followers to book${topic}`
          : type === "seasonal" ? `Celebrate ${cal?.name ?? "the season"} with the shop${topic}`
          : type === "event" ? `Invite people to ${cal?.name ?? "our event"}${topic}`
          : type === "team_intro" ? `Meet the team${topic}`
          : type === "process" ? `Show how the work gets done${topic}`
          : `Show where to find us${topic}`,
        hook_idea: hook,
        rationale: cal ? `${cal.name} is coming up, and this type was not used recently.` : type === "offer" ? "An active promotion exists and this photo was used least." : "This type was not used recently, and this photo was used least.",
        facts_used: facts,
        suggested_asset_ids: [primary.id, ...others.map((a) => a.id)],
        platform: "instagram_reels",
        target_length_s: 13,
        tone: business.tone || "friendly",
      });
    }
    return out;
  },
  async caption(input) {
    if (mockHooks.caption) return mockHooks.caption(input);
    const { brief, business, prefs, instruction } = input;
    // Spoken to the viewer: a reason to care, then what to do. Never a description of the video.
    const kind = (business.business_type || "local spot").toLowerCase();
    const tag = kind.replace(/[^a-z0-9]/g, "");
    const emoji = prefs.emoji === "many" ? " ✨🔥" : prefs.emoji === "few" ? " ✨" : "";
    const target = { short: 125, medium: 300, long: 600 }[prefs.length];
    const at = business.name ? ` at ${business.name}` : "";
    const lead = brief.offer ? `${brief.offer.slice(0, 160).replace(/[.!]+$/, "")}${at}. Treat yourself` : `Looking for a ${kind} you'll love? You'll feel right at home${at}`;
    let caption = `${lead}.${emoji} ${brief.call_to_action}.`;
    if (instruction && /longer/i.test(instruction)) caption = `${caption} Come see us.`;
    if (prefs.length === "long") caption = `${caption} We would love to see you soon.`;
    return { caption: caption.slice(0, target), hashtags: [`#${tag || "local"}`, "#smallbusiness", "#shoplocal"] };
  },
  async visualQa({ scenes }) {
    if (mockHooks.visualQa) return mockHooks.visualQa(scenes);
    return { scenes: scenes.map((s) => ({ scene_order: s.scene_order, fidelity: 5, issues: [], notes: "looks like the source photo" })) };
  },
  async planEdit({ video, instruction }): Promise<EditPlan> {
    // A few plain patterns, enough to exercise every kind of change without Claude.
    const t = instruction.toLowerCase();
    const plan: EditPlan = { summary: "", cannot_do: null, voice_mode: null, caption: null, hashtags: null, text_style: null, scenes: [] };
    const done: string[] = [];
    const sceneNo = /scene (\d+)/.exec(t);
    const n = sceneNo ? Number(sceneNo[1]) : null;
    if (/(bigger|larger) (text|words)|(text|words) (bigger|larger)/.test(t)) (plan.text_style = { text_mode: null, preset: null, position: null, color: null, size: "large" }), done.push("The text will be larger.");
    // Caption look: color, font, place and animation words the offline test AI understands.
    const look: Record<string, unknown> = {};
    const named: [RegExp, string][] = [[/yellow/, "#ffd400"], [/white/, "#ffffff"], [/black/, "#111111"], [/red/, "#ff3b30"], [/orange/, "#f26b2c"], [/pink/, "#ff4fa3"], [/blue/, "#4da3ff"], [/green/, "#34c759"]];
    const colorWord = named.find(([re]) => re.test(t));
    if (colorWord && /(text|words|captions?|subtitles?|font)/.test(t)) look.text_color = colorWord[1];
    for (const [re, v] of [[/karaoke|light up/, "karaoke"], [/word by word/, "word_by_word"], [/typewriter|type out/, "typewriter"], [/\bpop\b|bounce/, "pop"], [/fade/, "fade"], [/slide/, "slide"], [/big words|one word/, "one_word"], [/no animation|still/, "none"]] as [RegExp, string][]) if (re.test(t)) { look.animation = v; break; }
    for (const [re, v] of [[/at the top|to the top/, "top"], [/in the middle|to the middle|centre|center/, "middle"], [/at the bottom|to the bottom/, "bottom"]] as [RegExp, string][]) if (re.test(t)) { look.caption_position = v; break; }
    for (const f of ["modern", "headline", "rounded", "elegant", "marker", "script", "typewriter"]) if (new RegExp(`${f} font|font ${f}`).test(t)) look.font = f;
    if (/outline/.test(t)) look.background = "outline";
    if (/all caps|capital/.test(t)) look.uppercase = true;
    if (Object.keys(look).length) {
      plan.text_style = { ...(plan.text_style ?? { text_mode: null, preset: null, position: null, color: null, size: null }), ...look };
      done.push("The captions will look the way you asked.");
    }
    if (/subtitles|captions on/.test(t)) (plan.text_style = { ...(plan.text_style ?? { preset: null, position: null, color: null, size: null }), text_mode: "captions" }), done.push("Subtitles will show the voiceover.");
    if (/one voiceover|continuous|no gaps/.test(t)) (plan.voice_mode = "continuous"), done.push("One voiceover will run across the whole video.");
    if (/separate line|per scene/.test(t)) (plan.voice_mode = "per_scene"), done.push("Each scene will have its own line.");
    const say = /say "([^"]+)"/.exec(instruction);
    if (say && n && video.scenes.some((s) => s.scene_order === n)) {
      plan.scenes.push({ scene_order: n, voiceover: say[1], on_screen_text: null, duration_s: null, new_description: null, background_asset_id: null, redo: false });
      done.push(`Scene ${n} will say "${say[1]}".`);
    }
    if (/(redo|re-do|new take)/.test(t) && n && video.scenes.some((s) => s.scene_order === n)) {
      plan.scenes.push({ scene_order: n, voiceover: null, on_screen_text: null, duration_s: null, new_description: null, background_asset_id: null, redo: true });
      done.push(`Scene ${n} will be animated again.`);
    }
    // Music: mood, volume, none, a new track, or one of the owner's tracks by name.
    if (/music|song|track|soundtrack/.test(t)) {
      const m: NonNullable<EditPlan["music"]> = { mode: null, mood: null, track_id: null, volume: null, duck: null, new_track: null };
      if (/no music|without music|remove the music|turn off the music|music off/.test(t)) m.mode = "none";
      for (const [re, mood] of [[/calm|chill|relax|mellow|softer music/, "chill"], [/upbeat|happy|bright/, "upbeat"], [/warm|cozy|acoustic/, "warm"], [/epic|cinematic|dramatic/, "cinematic"], [/energetic|faster|hype/, "energetic"], [/elegant|classy|piano/, "elegant"], [/playful|fun/, "playful"]] as [RegExp, NonNullable<EditPlan["music"]>["mood"]][]) if (re.test(t)) { m.mood = mood; break; }
      if (/louder music|music louder|turn up the music/.test(t)) m.volume = "loud";
      if (/quieter music|music quieter|lower the music|turn down the music|music softer/.test(t)) m.volume = "quiet";
      if (/new (music|song|track)|different (music|song|track)|make (a|me a) (song|track)/.test(t)) m.new_track = true;
      const byName = video.music?.tracks.find((x) => t.includes(x.title.toLowerCase()));
      if (byName && m.mode !== "none") (m.mode = "track"), (m.track_id = byName.track_id);
      if (Object.values(m).some((v) => v !== null)) {
        plan.music = m;
        done.push(m.mode === "none" ? "The music will be removed." : m.new_track ? "Rample will make a new track for this video." : byName ? `The music will be “${byName.title}”.` : "The music will change the way you asked.");
      }
    }
    // Voice: who reads it, the mood, and the pace.
    if (/voice|narrat|reads?\b|sound(s)? (more|less)|talk|speak/.test(t)) {
      const v: NonNullable<EditPlan["voice"]> = { voice_id: null, style: null, speed: null };
      const voices = video.voice?.voices ?? [];
      const byName = voices.find((x) => new RegExp(`\\b${x.name.toLowerCase()}\\b`).test(t));
      const female = /\b(female|woman|women|lady|girl)\b/.test(t);
      const male = !female && /\b(male|man|men|guy|deeper)\b/.test(t);
      const pick = byName ?? (female ? voices.find((x) => /female/i.test(x.description) && x.voice_id !== video.voice?.current.voice_id) : male ? voices.find((x) => /\bmale/i.test(x.description) && !/female/i.test(x.description) && x.voice_id !== video.voice?.current.voice_id) : /different voice|another voice|new voice/.test(t) ? voices.find((x) => x.voice_id !== video.voice?.current.voice_id) : undefined);
      if (pick) v.voice_id = pick.voice_id;
      for (const [re, st] of [[/excit|hype|pumped/, "excited"], [/energetic|upbeat|lively|more energy/, "energetic"], [/sooth|gentle|soft/, "soothing"], [/calm|relax|chill/, "calm"], [/warm/, "warm"], [/friendl|cheerful|happ/, "friendly"], [/professional|serious|formal/, "professional"], [/natural|normal voice|plain/, "natural"]] as [RegExp, NonNullable<EditPlan["voice"]>["style"]][]) if (re.test(t)) { v.style = st; break; }
      if (/slower|slow down/.test(t)) v.speed = "slower";
      else if (/faster|speed up|quicker/.test(t)) v.speed = "faster";
      if (v.voice_id || v.style || v.speed) {
        plan.voice = v;
        done.push([pick && `${pick.name} will read the video`, v.style && `the voice will sound ${v.style}`, v.speed && `it will talk ${v.speed}`].filter(Boolean).join(", ").replace(/^./, (c) => c.toUpperCase()) + ".");
      }
    }
    plan.summary = done.join(" ") || "Nothing to change.";
    return plan;
  },
  async tieBreak(input) {
    if (mockHooks.tieBreak) return mockHooks.tieBreak(input);
    return { pick: "a", reason: "fits the brand tone" };
  },
};
