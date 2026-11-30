// Concept generator, Suggest ideas, and steer (PRD v3 Sections 6.2 and 6.3; FR-31.9 to FR-31.13,
// FR-31.34, FR-31.35, FR-31.42 to FR-31.44; PRD v4 AM4-14 to AM4-17).
import { hookRepeated, photoEligibility, type HistoryItem } from "../../core/automation-rules";
import { buildTypedFacts, deriveCta, type BriefFactContext } from "../../core/brief";
import type { CalendarCandidate } from "../../core/calendar";
import { containsFacts, describeUnsupported, isPromotionValid, validateFacts } from "../../core/facts";
import {
  citedCalendar,
  countVerifiable,
  eligibleTypes,
  primaryPhotoBlocked,
  rotationWindow,
  scoreCandidate,
  selectCandidate,
  topDistinctTypes,
  typePrerequisite,
  whyText,
  type PrereqContext,
  type ScoreBreakdown,
  type Scored,
} from "../../core/ideation";
import { localDate } from "../../core/schedule";
import type { Brief, ConceptDraft } from "../../core/schemas";
import { LIMITS, type ConceptType } from "../../core/vocab";
import { getAi } from "../ai";
import { withUsageScope } from "../usage";
import { audit } from "../audit";
import { config } from "../config";
import { json, maybe, newId, one, q, todayIso, UserError } from "../db";
import { activeSteer, calendarFor, factSourcesFor, getAssets, getBusiness, getPromotions, type Business, type Steer } from "../repo";
import { businessContext, eligibleAssetSummaries } from "./context";
import { createManualProject, type Project } from "./storyboard";

export interface ConceptRow extends ConceptDraft {
  id: string;
  business_id: string;
  run_id: string | null;
  batch_id: string | null;
  source: "auto" | "suggest";
  steer_id: string | null;
  external_signals: unknown[];
  picked: boolean;
  project_id: string | null;
  created_at: Date;
  candidate_group: string | null;
  score: number | null;
  score_breakdown: Partial<ScoreBreakdown>;
  selected: boolean;
  shown: boolean;
  calendar_ref: string | null;
}

export class ConceptFailure extends Error {}

interface History {
  /** Most recent first: selected automatic concepts only. */
  types: string[];
  hooks: string[];
  primaries: string[];
  items: HistoryItem[];
}

/** History and counts use only selected or shown candidates, so unchosen ones do not distort them (AM4-17). */
async function history(businessId: string): Promise<History> {
  const rows = await q<{ concept_type: string; hook_idea: string; suggested_asset_ids: string[]; created_at: Date; primary_asset: string | null }>(
    `SELECT c.concept_type, c.hook_idea, c.suggested_asset_ids, c.created_at,
       (SELECT s.background_asset_id FROM storyboard_versions v JOIN scenes s ON s.storyboard_version_id = v.id
        WHERE v.project_id = p.id AND s.scene_order = 1 ORDER BY v.version DESC LIMIT 1) AS primary_asset
     FROM concepts c JOIN projects p ON p.concept_id = c.id
     WHERE c.business_id = $1 AND p.origin = 'auto' AND c.selected ORDER BY c.created_at DESC LIMIT 30`,
    [businessId],
  );
  const items = rows.map((r) => ({ concept_type: r.concept_type, hook: r.hook_idea, primary_asset_id: r.primary_asset ?? r.suggested_asset_ids[0] ?? null, created_at: r.created_at }));
  return { types: items.map((i) => i.concept_type), hooks: items.map((i) => i.hook), primaries: items.map((i) => i.primary_asset_id).filter((x): x is string => Boolean(x)), items };
}

async function feedbackByType(businessId: string): Promise<{ summary: string; byType: Record<string, { up: number; down: number }> }> {
  const rows = await q<{ thumb: string; reason: string | null; concept_type: string | null }>(
    `SELECT fb.thumb, fb.reason, c.concept_type FROM video_feedback fb JOIN final_videos f ON f.id = fb.final_video_id JOIN projects p ON p.id = f.project_id
     LEFT JOIN concepts c ON c.id = p.concept_id WHERE p.business_id = $1 ORDER BY fb.created_at DESC LIMIT 40`,
    [businessId],
  );
  const shown = await one<{ n: number }>("SELECT COUNT(*)::int AS n FROM concepts WHERE business_id = $1 AND source = 'suggest' AND shown AND NOT picked", [businessId]);
  const byType: Record<string, { up: number; down: number }> = {};
  for (const r of rows) {
    if (!r.concept_type) continue;
    byType[r.concept_type] ??= { up: 0, down: 0 };
    byType[r.concept_type][r.thumb === "up" ? "up" : "down"]++;
  }
  const recent = rows.slice(0, 10);
  if (!recent.length && !shown.n) return { summary: "", byType };
  const ups = recent.filter((r) => r.thumb === "up").length;
  const reasons = recent.filter((r) => r.reason).map((r) => r.reason).slice(0, 5);
  return { summary: `${ups}/${recent.length} recent videos got a thumbs up. Recent reasons for thumbs down: ${reasons.join(" | ") || "none"}. ${shown.n} suggested concepts were shown and not picked.`, byType };
}

async function assetUsage(businessId: string, now: Date): Promise<Record<string, number>> {
  const rows = await q<{ background_asset_id: string; n: number }>(
    `SELECT s.background_asset_id, COUNT(*)::int AS n FROM scenes s JOIN storyboard_versions v ON v.id = s.storyboard_version_id JOIN projects p ON p.id = v.project_id
     WHERE p.business_id = $1 AND v.created_at >= $2 AND v.state <> 'draft' GROUP BY s.background_asset_id`,
    [businessId, new Date(now.getTime() - 60 * 86_400_000)],
  );
  return Object.fromEntries(rows.map((r) => [r.background_asset_id, Number(r.n)]));
}

interface IdeationContext {
  b: Business;
  postDate: string;
  nextPostDate: string | null;
  calendar: CalendarCandidate[];
  prereq: PrereqContext;
  allowed: ConceptType[];
  eligibleIds: Set<string>;
  eligibleAreas: Map<string, { area: string | null; consentTeam: boolean }>;
  suitability: Record<string, string>;
  steer: Steer | null;
  hist: History;
  now: Date;
  /** Hook and photo variety only bind automatic runs outside pre-production test mode. */
  enforceVariety: boolean;
  factCtx: BriefFactContext;
}

async function ideationContext(businessId: string, now: Date, postAt: Date | null, source: "auto" | "suggest"): Promise<IdeationContext> {
  const b = await getBusiness(businessId);
  const tz = b.timezone || "America/Chicago";
  // Windows resolve in the business's time zone against the planned post date (AM4-15).
  const postDate = localDate(postAt ?? now, tz);
  const { nextScheduledRun } = await import("./automation");
  const nextPlan = postAt ? await nextScheduledRun(b, postAt) : null;
  const nextPostDate = nextPlan?.targetPostAt ? localDate(nextPlan.targetPostAt, tz) : null;
  const calendar = await calendarFor(businessId, postDate);
  const assets = (await getAssets(businessId)).filter((a) => photoEligibility(a).eligible);
  const promos = (await getPromotions(businessId)).filter((p) => isPromotionValid(p, postDate) || isPromotionValid(p, todayIso(now)));
  const prereq: PrereqContext = {
    hasPromotion: promos.length > 0,
    hasServices: b.services.length > 0,
    hasBookingLink: Boolean(b.booking_link),
    hasAddress: Boolean(b.address),
    calendar,
    photoAreas: [...new Set(assets.map((a) => a.area).filter((x): x is string => Boolean(x)))],
    teamPhotosWithConsent: assets.filter((a) => a.area === "team" && (a.consent || !a.customer_face)).length,
  };
  return {
    b,
    postDate,
    nextPostDate,
    calendar,
    prereq,
    allowed: eligibleTypes(prereq),
    eligibleIds: new Set(assets.map((a) => a.id)),
    eligibleAreas: new Map(assets.map((a) => [a.id, { area: a.area, consentTeam: a.area === "team" && (a.consent || !a.customer_face) }])),
    suitability: Object.fromEntries(assets.map((a) => [a.id, a.animation_suitability])),
    steer: await activeSteer(businessId, todayIso(now)),
    hist: await history(businessId),
    now,
    enforceVariety: source === "auto" && !config.preProduction,
    factCtx: {
      services: b.services,
      promotions: promos,
      calendar: calendar.map((c) => ({ id: c.id, name: c.name, start: c.start, end: c.end, kind: c.kind })),
      booking_link: b.booking_link,
      address: b.address,
      extra_facts: b.extra_facts,
      hours: b.hours,
    },
  };
}

/** Code-level checks on a candidate: type prerequisites, facts_used references, photos, facts in text, hook and photo variety. */
async function conceptProblems(c: ConceptDraft, ctx: IdeationContext): Promise<string[]> {
  const problems: string[] = [];
  if (!ctx.allowed.includes(c.concept_type)) problems.push(`concept_type ${c.concept_type} ${typePrerequisite(c.concept_type, ctx.prereq) ?? "is not available"}`);
  const promos = ctx.factCtx.promotions;
  for (const ref of c.facts_used) {
    const [kind, ...rest] = ref.split(":");
    const val = rest.join(":");
    if (kind === "promotion" && !promos.some((p) => p.id === val)) problems.push(`facts_used ${ref} is not an active promotion`);
    else if (kind === "service" && !ctx.b.services.some((s) => s.name.toLowerCase() === val.toLowerCase())) problems.push(`facts_used ${ref} is not a listed service`);
    else if (kind === "profile" && !(ctx.b as unknown as Record<string, unknown>)[val]) problems.push(`facts_used ${ref} is empty in the profile`);
    // A made-up calendar id, or an item outside its window, is rejected.
    else if (kind === "calendar" && !ctx.calendar.some((i) => i.id === val)) problems.push(`facts_used ${ref} is not a calendar item inside its window`);
    else if (!["promotion", "service", "profile", "calendar"].includes(kind)) problems.push(`facts_used ${ref} is not a recognised reference`);
  }
  const cal = citedCalendar(c, ctx.calendar);
  if (c.concept_type === "offer" && !c.facts_used.some((f) => f.startsWith("promotion:") && promos.some((p) => `promotion:${p.id}` === f))) problems.push("an offer concept needs an active promotion in facts_used");
  if (c.concept_type === "booking_reminder" && !ctx.b.booking_link) problems.push("booking_reminder needs a booking link in the profile");
  if (c.concept_type === "seasonal" && !(cal && (cal.source === "builtin" || cal.kind === "owner_holiday"))) problems.push("a seasonal concept must cite a holiday or season as calendar:<id>");
  if (c.concept_type === "event" && !(cal && cal.source === "owner" && cal.kind === "event")) problems.push("an event concept must cite an owner calendar event as calendar:<id>");
  if (cal?.kind === "closure" || cal?.kind === "note") problems.push(`${cal.kind} items steer content but are not a video topic`);
  const photos = c.suggested_asset_ids.filter((id) => ctx.eligibleIds.has(id));
  if (photos.length === 0) problems.push("suggested_asset_ids must include at least one eligible photo");
  if (photos.length !== c.suggested_asset_ids.length) problems.push("suggested_asset_ids includes photos that are not eligible");
  const primary = ctx.eligibleAreas.get(c.suggested_asset_ids[0] ?? "");
  if (c.concept_type === "team_intro" && !primary?.consentTeam) problems.push("team_intro must open on an eligible team photo with consent");
  if (c.concept_type === "process" && !["workstation", "wash_station", "finished_work"].includes(primary?.area ?? "")) problems.push("process must open on a workstation, wash station or finished-work photo");
  if (c.concept_type === "location_spotlight" && !["storefront", "sign", "interior_wide"].includes(primary?.area ?? "")) problems.push("location_spotlight must open on a storefront, sign or wide interior photo");
  // Promotions and calendar items are judged at the planned post date (AM4-15).
  const sources = await factSourcesFor(ctx.b.id, { today: ctx.postDate, calendarDate: ctx.postDate });
  const facts = validateFacts([{ field: "goal", text: c.goal }, { field: "hook_idea", text: c.hook_idea }, { field: "rationale", text: c.rationale }], sources);
  if (!facts.ok) problems.push(describeUnsupported(facts.unsupported));
  if (ctx.enforceVariety) {
    // A hook is never repeated within 14 days; the primary photo is counted in videos, not days (AM4-16).
    if (hookRepeated(c.hook_idea, ctx.hist.items, ctx.now)) problems.push("the same hook was used in the last 14 days");
    if (primaryPhotoBlocked(c.suggested_asset_ids[0] ?? null, ctx.hist.primaries, ctx.eligibleIds.size)) problems.push("the primary photo was the main photo of one of the last few automatic videos");
  }
  return problems;
}

interface Generated {
  valid: ConceptDraft[];
  invalid: { draft: ConceptDraft; problems: string[] }[];
  usageGroup: string;
}

/**
 * Asks Claude for candidates of different types in one call (AM4-17). Invalid
 * ones are dropped by the code checks; if fewer than 2 remain, the shortfall
 * is regenerated once.
 */
async function generateCandidates(ctx: IdeationContext, count: number): Promise<Generated> {
  if (ctx.eligibleIds.size === 0) throw new UserError("Upload and tag photos first.");
  const business = await businessContext(ctx.b.id, todayIso(ctx.now));
  const assets = await eligibleAssetSummaries(ctx.b.id);
  const usage = await assetUsage(ctx.b.id, ctx.now);
  const fb = await feedbackByType(ctx.b.id);
  const usageGroup = newId("ug_");
  const valid: ConceptDraft[] = [];
  const invalid: { draft: ConceptDraft; problems: string[] }[] = [];
  let feedback: string[] | undefined;
  let need = count;
  for (let attempt = 0; attempt < 2 && need > 0; attempt++) {
    const drafts = await withUsageScope({ businessId: ctx.b.id, usageGroup }, () =>
      getAi().concepts({
        count: need,
        business,
        assets,
        history: ctx.hist.items.slice(0, 10).map((h) => ({ ...h, created_at: new Date(h.created_at).toISOString() })),
        steer: ctx.steer ? { id: ctx.steer.id, direction: ctx.steer.direction, end_date: ctx.steer.end_date } : null,
        feedbackSummary: fb.summary,
        assetUsage: usage,
        feedback,
        allowedTypes: ctx.allowed,
        calendar: ctx.calendar.map((c) => ({ id: c.id, name: c.name, kind: c.kind, start: c.start, end: c.end, notes: c.notes, days_until: c.daysUntil })),
        postDate: ctx.postDate,
        recentTypes: ctx.hist.types.slice(0, 6),
      }),
    );
    feedback = [];
    for (const d of drafts) {
      const problems = await conceptProblems(d, ctx);
      if (problems.length) {
        invalid.push({ draft: d, problems });
        feedback.push(`${d.concept_type}: ${problems.join("; ")}`);
      } else valid.push(d);
    }
    if (valid.length >= Math.min(2, count)) break;
    need = Math.min(count, Math.max(1, 2 - valid.length));
  }
  if (valid.length === 0) throw new ConceptFailure(feedback?.join(" | ") || "No valid concept could be generated.");
  return { valid, invalid, usageGroup };
}

function scoreAll(valid: ConceptDraft[], ctx: IdeationContext, usage: Record<string, number>, fbByType: Record<string, { up: number; down: number }>): Scored<ConceptDraft>[] {
  const k = rotationWindow(ctx.allowed.length);
  return valid.map((c, index) => ({
    candidate: c,
    index,
    score: scoreCandidate(c, {
      recentTypes: ctx.hist.types,
      rotationK: k,
      recentHooks: ctx.hist.hooks,
      calendar: ctx.calendar,
      promotions: ctx.factCtx.promotions,
      postDate: ctx.postDate,
      nextPostDate: ctx.nextPostDate,
      photoUsage: usage,
      photoSuitability: ctx.suitability,
      feedback: fbByType,
      factCount: (x) => countVerifiable(buildTypedFacts(x.facts_used, ctx.factCtx, { conceptType: x.concept_type }).map((f) => f.text)),
    }),
  }));
}

/** If the top two are within 5 points, one low-effort Claude call picks between them; on failure the higher score, then the earlier candidate. */
async function tieBreak(pair: [Scored<ConceptDraft>, Scored<ConceptDraft>], ctx: IdeationContext, usageGroup: string): Promise<Scored<ConceptDraft>> {
  try {
    const r = await withUsageScope({ businessId: ctx.b.id, usageGroup }, () =>
      getAi().tieBreak({
        a: { goal: pair[0].candidate.goal, hook: pair[0].candidate.hook_idea, rationale: pair[0].candidate.rationale },
        b: { goal: pair[1].candidate.goal, hook: pair[1].candidate.hook_idea, rationale: pair[1].candidate.rationale },
        tone: ctx.b.tone,
      }),
    );
    return r.pick === "b" ? pair[1] : pair[0];
  } catch (e) {
    await audit("ideation", "concept_pick.fallback", "business", ctx.b.id, { error: String(e).slice(0, 300) });
    return pair[0].score.total >= pair[1].score.total ? pair[0] : pair[1];
  }
}

async function storeCandidates(input: {
  ctx: IdeationContext;
  source: "auto" | "suggest";
  runId: string | null;
  usageGroup: string;
  scored: Scored<ConceptDraft>[];
  invalid: { draft: ConceptDraft; problems: string[] }[];
  selected: Set<number>;
  shown: Set<number>;
}): Promise<Map<number, ConceptRow>> {
  const group = newId("cg_");
  const batchId = input.source === "suggest" ? newId("batch_") : null;
  const offered = input.ctx.calendar.map((c) => ({ id: c.id, name: c.name, kind: c.kind, start: c.start, end: c.end }));
  const out = new Map<number, ConceptRow>();
  // Keep every candidate, with its score, breakdown, and whether it was selected or shown.
  const rows: { c: ConceptDraft; score: ScoreBreakdown | null; idx: number | null; problems?: string[] }[] = [
    ...input.scored.map((s) => ({ c: s.candidate, score: s.score, idx: s.index })),
    ...input.invalid.map((i) => ({ c: i.draft, score: null, idx: null, problems: i.problems })),
  ];
  for (const r of rows) {
    const id = newId("c_");
    const cal = citedCalendar(r.c, input.ctx.calendar);
    const breakdown = r.score ?? { invalid: r.problems ?? [] };
    await q(
      `INSERT INTO concepts (id, business_id, run_id, batch_id, source, steer_id, concept_type, goal, hook_idea, rationale, facts_used, suggested_asset_ids, platform, target_length_s, tone, external_signals, usage_group,
         candidate_group, score, score_breakdown, selected, shown, calendar_ref)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23)`,
      [
        id, input.ctx.b.id, input.runId, batchId, input.source, input.ctx.steer?.id ?? null, r.c.concept_type, r.c.goal, r.c.hook_idea, r.c.rationale, json(r.c.facts_used), json(r.c.suggested_asset_ids),
        r.c.platform, Math.min(15, Math.max(10, r.c.target_length_s)), r.c.tone, json(offered), input.usageGroup, group, r.score?.total ?? null, json(breakdown),
        r.idx !== null && input.selected.has(r.idx), r.idx !== null && input.shown.has(r.idx), cal?.id ?? null,
      ],
    );
    if (r.idx !== null) out.set(r.idx, await one<ConceptRow>("SELECT * FROM concepts WHERE id = $1", [id]));
  }
  return out;
}

export interface PickedConcept {
  concept: ConceptRow;
  context: { why: string; score: number; breakdown: ScoreBreakdown; calendar: { id: string; name: string; start: string; end: string } | null; rationale: string; post_date: string };
}

/**
 * An automatic run's idea (AM4-17): 4 candidates, scored in code, a
 * time-critical item beats any generic idea, and Claude only breaks close ties.
 */
export async function selectConceptForRun(input: { businessId: string; runId: string | null; now: Date; postAt: Date | null }): Promise<PickedConcept> {
  const ctx = await ideationContext(input.businessId, input.now, input.postAt, "auto");
  const gen = await generateCandidates(ctx, LIMITS.candidatesPerRun);
  const scored = scoreAll(gen.valid, ctx, await assetUsage(input.businessId, input.now), (await feedbackByType(input.businessId)).byType);
  const sel = selectCandidate(scored);
  const winner = sel.tieBreak ? await tieBreak(sel.tieBreak, ctx, gen.usageGroup) : sel.winner;
  const rows = await storeCandidates({ ctx, source: "auto", runId: input.runId, usageGroup: gen.usageGroup, scored, invalid: gen.invalid, selected: new Set([winner.index]), shown: new Set() });
  const concept = rows.get(winner.index)!;
  const cal = citedCalendar(winner.candidate, ctx.calendar);
  await audit("ideation", "concept.selected", "concept", concept.id, { score: winner.score.total, tie_break: Boolean(sel.tieBreak), candidates: scored.length, invalid: gen.invalid.length });
  return {
    concept,
    context: {
      why: whyText(winner.score),
      score: winner.score.total,
      breakdown: winner.score,
      calendar: cal ? { id: cal.id, name: cal.name, start: cal.start, end: cal.end } : null,
      rationale: winner.candidate.rationale,
      post_date: ctx.postDate,
    },
  };
}

/** Kept for scripts and tests: generate and store `count` scored ideas. */
export async function generateConcepts(input: { businessId: string; count: number; source: "auto" | "suggest"; runId?: string | null; now?: Date }): Promise<ConceptRow[]> {
  if (input.source === "auto") return [(await selectConceptForRun({ businessId: input.businessId, runId: input.runId ?? null, now: input.now ?? new Date(), postAt: null })).concept];
  return suggestIdeasImpl(input.businessId, input.now ?? new Date(), input.count);
}

async function suggestIdeasImpl(businessId: string, now: Date, show: number): Promise<ConceptRow[]> {
  const ctx = await ideationContext(businessId, now, null, "suggest");
  const gen = await generateCandidates(ctx, LIMITS.candidatesPerSuggest);
  const scored = scoreAll(gen.valid, ctx, await assetUsage(businessId, now), (await feedbackByType(businessId)).byType);
  // Q23: Suggest ideas uses the same pipeline: generate 6, show the top 3 of different types.
  const top = topDistinctTypes(scored, show);
  const shownIdx = new Set(top.map((t) => t.index));
  const rows = await storeCandidates({ ctx, source: "suggest", runId: null, usageGroup: gen.usageGroup, scored, invalid: gen.invalid, selected: new Set(), shown: shownIdx });
  return top.map((t) => rows.get(t.index)!);
}

export async function suggestIdeas(businessId: string, actor: string): Promise<ConceptRow[]> {
  const rows = await suggestIdeasImpl(businessId, new Date(), 3);
  await audit(actor, "concepts.suggested", "business", businessId, { ids: rows.map((r) => r.id) });
  return rows;
}

/**
 * AM4-14: a concept becomes the brief. must_include_facts is built in code from
 * facts_used as typed entries, and the call to action comes from the profile.
 */
export async function conceptToBrief(c: ConceptRow, opts: { postAt?: Date | null } = {}): Promise<Brief> {
  const b = await getBusiness(c.business_id);
  const postDate = localDate(opts.postAt ?? new Date(c.created_at), b.timezone || "America/Chicago");
  const promos = (await getPromotions(c.business_id)).filter((p) => isPromotionValid(p, postDate) || isPromotionValid(p, todayIso()));
  const calendar = await calendarFor(c.business_id, postDate);
  const facts = buildTypedFacts(c.facts_used, { services: b.services, promotions: promos, calendar: calendar.map((i) => ({ id: i.id, name: i.name, start: i.start, end: i.end, kind: i.kind })), booking_link: b.booking_link, address: b.address, extra_facts: b.extra_facts, hours: b.hours }, { conceptType: c.concept_type });
  const promoId = c.facts_used.find((f) => f.startsWith("promotion:"))?.slice("promotion:".length);
  const promo = c.concept_type === "offer" && promoId ? promos.find((p) => p.id === promoId) : null;
  return {
    goal: c.goal,
    offer: promo ? promo.offer_text : null,
    audience: b.audience || "local customers",
    tone: c.tone || b.tone || "friendly",
    platform: "instagram_reels",
    target_length_s: Number(c.target_length_s),
    hook_idea: c.hook_idea,
    must_include_facts: facts.map((f) => f.text),
    call_to_action: deriveCta(b),
    typed_facts: facts,
  };
}

/** AM4-14: the brief's facts are checked before the storyboard is drafted. Returns a description of the problems, or null. */
export async function briefFactProblems(businessId: string, brief: Brief, at: Date): Promise<string | null> {
  const b = await getBusiness(businessId);
  const postDate = localDate(at, b.timezone || "America/Chicago");
  const sources = await factSourcesFor(businessId, { today: postDate, calendarDate: postDate });
  const r = validateFacts(
    [
      { field: "brief.goal", text: brief.goal },
      { field: "brief.offer", text: brief.offer },
      { field: "brief.hook_idea", text: brief.hook_idea },
      { field: "brief.call_to_action", text: brief.call_to_action },
      ...brief.must_include_facts.map((t, i) => ({ field: `brief.must_include_facts[${i}]`, text: t })),
    ],
    sources,
  );
  return r.ok ? null : describeUnsupported(r.unsupported);
}

/** Picking a concept prefills the editable Manual Mode brief; no credits are spent (FR-31.35). */
export async function pickConcept(conceptId: string, businessId: string, actor: string): Promise<Project> {
  const c = await maybe<ConceptRow>("SELECT * FROM concepts WHERE id = $1 AND business_id = $2 AND source = 'suggest'", [conceptId, businessId]);
  if (!c) throw new UserError("Idea not found.");
  if (c.picked && c.project_id) throw new UserError("You already picked this idea.");
  const brief = await conceptToBrief(c);
  const p = await createManualProject({ businessId, actor, prompt: "", origin: "suggested", conceptId, prefilledBrief: brief });
  await q("UPDATE concepts SET picked = true, selected = true, project_id = $2 WHERE id = $1", [conceptId, p.id]);
  await q("UPDATE projects SET idea_context = $2 WHERE id = $1", [p.id, json({ why: c.score_breakdown?.reasons ? whyText(c.score_breakdown as ScoreBreakdown) : null, rationale: c.rationale, calendar: c.calendar_ref ? { id: c.calendar_ref } : null })]);
  return p;
}

// ---------------------------------------------------------------- steer

export async function setSteer(businessId: string, actor: string, direction: string, startDate: string, endDate: string): Promise<{ steer: Steer; warning: string | null }> {
  const text = direction.trim().slice(0, 300);
  if (!text) throw new UserError("Describe what to talk about.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) throw new UserError("Pick a start and end date.");
  if (endDate < startDate) throw new UserError("The end date must be after the start date.");
  if (await maybe("SELECT 1 FROM steers WHERE business_id = $1 AND status = 'active'", [businessId])) throw new UserError("One steer can be active at a time. End the current steer first.");
  const id = newId("steer_");
  await q("INSERT INTO steers (id, business_id, direction, start_date, end_date) VALUES ($1,$2,$3,$4,$5)", [id, businessId, text, startDate, endDate]);
  await audit(actor, "steer.set", "steer", id, { startDate, endDate });
  const warning = containsFacts(text)
    ? "Your steer mentions a price, discount, time, or date. Add it as an active promotion so videos can state it; until then, videos will talk about the topic without numbers or dates."
    : null;
  return { steer: await one<Steer>("SELECT * FROM steers WHERE id = $1", [id]), warning };
}

export async function endSteer(businessId: string, actor: string): Promise<void> {
  const s = await maybe<Steer>("SELECT * FROM steers WHERE business_id = $1 AND status = 'active'", [businessId]);
  if (!s) return;
  await q("UPDATE steers SET status = 'ended', end_date = GREATEST(start_date, LEAST(end_date, CURRENT_DATE)) WHERE id = $1", [s.id]);
  await audit(actor, "steer.ended", "steer", s.id);
}
