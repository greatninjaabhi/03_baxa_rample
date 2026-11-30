// Concept generator, Suggest ideas, and steer (PRD Sections 6.2 and 6.3; FR-31.9 to FR-31.13, FR-31.34, FR-31.35, FR-31.42 to FR-31.44).
import { varietyViolations, type HistoryItem } from "../../core/automation-rules";
import { containsFacts, describeUnsupported, isPromotionValid, validateFacts } from "../../core/facts";
import type { Brief, ConceptDraft } from "../../core/schemas";
import { getAi } from "../ai";
import { withUsageScope } from "../usage";
import { audit } from "../audit";
import { config } from "../config";
import { json, maybe, newId, one, q, todayIso, UserError } from "../db";
import { activeSteer, factSourcesFor, getBusiness, getPromotions, type Steer } from "../repo";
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
}

async function history(businessId: string, now: Date): Promise<HistoryItem[]> {
  const rows = await q<{ concept_type: string; hook_idea: string; suggested_asset_ids: string[]; created_at: Date; primary_asset: string | null }>(
    `SELECT c.concept_type, c.hook_idea, c.suggested_asset_ids, c.created_at,
       (SELECT s.background_asset_id FROM storyboard_versions v JOIN scenes s ON s.storyboard_version_id = v.id
        WHERE v.project_id = p.id AND s.scene_order = 1 ORDER BY v.version DESC LIMIT 1) AS primary_asset
     FROM concepts c JOIN projects p ON p.concept_id = c.id
     WHERE c.business_id = $1 AND p.origin = 'auto' AND c.created_at >= $2`,
    [businessId, new Date(now.getTime() - 14 * 86_400_000)],
  );
  return rows.map((r) => ({ concept_type: r.concept_type, hook: r.hook_idea, primary_asset_id: r.primary_asset ?? r.suggested_asset_ids[0] ?? null, created_at: r.created_at }));
}

async function feedbackSummary(businessId: string): Promise<string> {
  const rows = await q<{ thumb: string; reason: string | null; stars: number | null }>(
    `SELECT fb.thumb, fb.reason, fb.stars FROM video_feedback fb JOIN final_videos f ON f.id = fb.final_video_id JOIN projects p ON p.id = f.project_id
     WHERE p.business_id = $1 ORDER BY fb.created_at DESC LIMIT 10`,
    [businessId],
  );
  const shown = await one<{ n: number }>("SELECT COUNT(*)::int AS n FROM concepts WHERE business_id = $1 AND source = 'suggest' AND NOT picked", [businessId]);
  if (!rows.length && !shown.n) return "";
  const ups = rows.filter((r) => r.thumb === "up").length;
  const reasons = rows.filter((r) => r.reason).map((r) => r.reason).slice(0, 5);
  return `${ups}/${rows.length} recent videos got a thumbs up. Recent reasons for thumbs down: ${reasons.join(" | ") || "none"}. ${shown.n} suggested concepts were shown and not picked.`;
}

async function assetUsage(businessId: string): Promise<Record<string, number>> {
  const rows = await q<{ background_asset_id: string; n: number }>(
    `SELECT s.background_asset_id, COUNT(*)::int AS n FROM scenes s JOIN storyboard_versions v ON v.id = s.storyboard_version_id JOIN projects p ON p.id = v.project_id
     WHERE p.business_id = $1 AND v.created_at >= now() - interval '60 days' GROUP BY s.background_asset_id`,
    [businessId],
  );
  return Object.fromEntries(rows.map((r) => [r.background_asset_id, Number(r.n)]));
}

/** Code-level checks on a concept: facts_used references, offer rules, photos, facts in text, variety. */
async function conceptProblems(c: ConceptDraft, ctx: { businessId: string; eligibleIds: Set<string>; steer: Steer | null; hist: HistoryItem[]; now: Date; enforceVariety: boolean }): Promise<string[]> {
  const problems: string[] = [];
  const b = await getBusiness(ctx.businessId);
  const today = todayIso(ctx.now);
  const promos = (await getPromotions(ctx.businessId)).filter((p) => isPromotionValid(p, today));
  for (const ref of c.facts_used) {
    const [kind, ...rest] = ref.split(":");
    const val = rest.join(":");
    if (kind === "promotion" && !promos.some((p) => p.id === val)) problems.push(`facts_used ${ref} is not an active promotion`);
    else if (kind === "service" && !b.services.some((s) => s.name.toLowerCase() === val.toLowerCase())) problems.push(`facts_used ${ref} is not a listed service`);
    else if (kind === "profile" && !(b as unknown as Record<string, unknown>)[val]) problems.push(`facts_used ${ref} is empty in the profile`);
    else if (!["promotion", "service", "profile"].includes(kind)) problems.push(`facts_used ${ref} is not a recognised reference`);
  }
  if (c.concept_type === "offer" && !c.facts_used.some((f) => f.startsWith("promotion:") && promos.some((p) => `promotion:${p.id}` === f)))
    problems.push("an offer concept needs an active promotion in facts_used");
  if (c.concept_type === "booking_reminder" && !b.booking_link) problems.push("booking_reminder needs a booking link in the profile");
  const photos = c.suggested_asset_ids.filter((id) => ctx.eligibleIds.has(id));
  if (photos.length === 0) problems.push("suggested_asset_ids must include at least one eligible photo");
  if (photos.length !== c.suggested_asset_ids.length) problems.push("suggested_asset_ids includes photos that are not eligible");
  const sources = await factSourcesFor(ctx.businessId, { today });
  const facts = validateFacts([{ field: "goal", text: c.goal }, { field: "hook_idea", text: c.hook_idea }, { field: "rationale", text: c.rationale }], sources);
  if (!facts.ok) problems.push(describeUnsupported(facts.unsupported));
  if (ctx.enforceVariety) {
    const v = varietyViolations({ concept_type: c.concept_type, hook: c.hook_idea, primary_asset_id: c.suggested_asset_ids[0] ?? null }, ctx.hist, { now: ctx.now, steerActive: Boolean(ctx.steer) });
    problems.push(...v);
  }
  return problems;
}

/**
 * Returns schema- and code-validated concepts. Invalid output triggers one
 * regeneration; concepts still invalid after that are dropped.
 */
export async function generateConcepts(input: { businessId: string; count: number; source: "auto" | "suggest"; runId?: string | null; now?: Date }): Promise<ConceptRow[]> {
  const now = input.now ?? new Date();
  const business = await businessContext(input.businessId, todayIso(now));
  const assets = await eligibleAssetSummaries(input.businessId);
  if (assets.length === 0) throw new UserError("Upload and tag photos first.");
  const steer = await activeSteer(input.businessId, todayIso(now));
  const hist = await history(input.businessId, now);
  // Pre-production test mode allows repeated test runs, so the 14-day variety rule is off.
  const ctx = { businessId: input.businessId, eligibleIds: new Set(assets.map((a) => a.id)), steer, hist, now, enforceVariety: input.source === "auto" && !config.preProduction };
  const usage = await assetUsage(input.businessId);
  const fbSummary = await feedbackSummary(input.businessId);
  const usageGroup = newId("ug_");
  const accepted: ConceptDraft[] = [];
  let feedback: string[] | undefined;
  for (let attempt = 0; attempt < 2 && accepted.length < input.count; attempt++) {
    const need = input.count - accepted.length;
    const drafts = await withUsageScope({ businessId: input.businessId, usageGroup }, () => getAi().concepts({
      count: need,
      business,
      assets,
      history: hist.map((h) => ({ ...h, created_at: new Date(h.created_at).toISOString() })),
      steer: steer ? { id: steer.id, direction: steer.direction, end_date: steer.end_date } : null,
      feedbackSummary: fbSummary,
      assetUsage: usage,
      feedback,
    }));
    feedback = [];
    for (const d of drafts) {
      if (accepted.length >= input.count) break;
      const problems = await conceptProblems(d, ctx);
      // Suggest ideas: three different concept types where the profile allows.
      if (input.source === "suggest" && accepted.some((a) => a.concept_type === d.concept_type) && !steer) problems.push(`concept_type ${d.concept_type} was already suggested`);
      if (problems.length) feedback.push(`${d.concept_type}: ${problems.join("; ")}`);
      else accepted.push(d);
    }
  }
  const batchId = input.source === "suggest" ? newId("batch_") : null;
  const rows: ConceptRow[] = [];
  for (const c of accepted) {
    const id = newId("c_");
    await q(
      `INSERT INTO concepts (id, business_id, run_id, batch_id, source, steer_id, concept_type, goal, hook_idea, rationale, facts_used, suggested_asset_ids, platform, target_length_s, tone, external_signals, usage_group)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,'[]',$16)`,
      [id, input.businessId, input.runId ?? null, batchId, input.source, steer?.id ?? null, c.concept_type, c.goal, c.hook_idea, c.rationale, json(c.facts_used), json(c.suggested_asset_ids), c.platform, Math.min(15, Math.max(10, c.target_length_s)), c.tone, usageGroup],
    );
    rows.push(await one<ConceptRow>("SELECT * FROM concepts WHERE id = $1", [id]));
  }
  if (rows.length === 0) throw new ConceptFailure(feedback?.join(" | ") || "No valid concept could be generated.");
  return rows;
}

export class ConceptFailure extends Error {}

/** A concept becomes the improved brief for the storyboard step. Offer text and price are copied from the promotion. */
export async function conceptToBrief(c: ConceptRow): Promise<Brief> {
  const b = await getBusiness(c.business_id);
  const promoId = c.facts_used.find((f) => f.startsWith("promotion:"))?.slice("promotion:".length);
  const promo = c.concept_type === "offer" && promoId ? await maybe<{ offer_text: string; price: string; valid_days: string[]; end_date: string | null }>("SELECT * FROM promotions WHERE id = $1", [promoId]) : null;
  const offer = promo ? promo.offer_text : null;
  return {
    goal: c.goal,
    offer,
    audience: b.audience || "local customers",
    tone: c.tone || b.tone || "friendly",
    platform: "instagram_reels",
    target_length_s: Number(c.target_length_s),
    hook_idea: c.hook_idea,
    must_include_facts: offer ? [offer] : [],
    call_to_action: b.booking_link ? "Book online today" : "Visit us today",
  };
}

export async function suggestIdeas(businessId: string, actor: string): Promise<ConceptRow[]> {
  const rows = await generateConcepts({ businessId, count: 3, source: "suggest" });
  await audit(actor, "concepts.suggested", "business", businessId, { ids: rows.map((r) => r.id) });
  return rows;
}

/** Picking a concept prefills the editable Manual Mode brief; no credits are spent (FR-31.35). */
export async function pickConcept(conceptId: string, businessId: string, actor: string): Promise<Project> {
  const c = await maybe<ConceptRow>("SELECT * FROM concepts WHERE id = $1 AND business_id = $2 AND source = 'suggest'", [conceptId, businessId]);
  if (!c) throw new UserError("Idea not found.");
  if (c.picked && c.project_id) throw new UserError("You already picked this idea.");
  const brief = await conceptToBrief(c);
  const p = await createManualProject({ businessId, actor, prompt: "", origin: "suggested", conceptId, prefilledBrief: brief });
  await q("UPDATE concepts SET picked = true, project_id = $2 WHERE id = $1", [conceptId, p.id]);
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
