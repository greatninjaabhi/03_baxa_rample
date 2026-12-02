// Brief, storyboard, routing, revisions, approval (PRD Sections 3.2, 5, 6; FR-5 to FR-22, FR-33, FR-35).
import { applyCaptionPrefs, fallbackCaption, findBanned, normalizeCaptionPrefs } from "../../core/caption-prefs";
import { verifyDetail, type DetailSources } from "../../core/details";
import { primaryPhotoBlocked } from "../../core/ideation";
import { describeUnsupported, validateFacts, type FactSources } from "../../core/facts";
import { describesFrame, frameTalkProblems } from "../../core/viewer-voice";
import { canApprove, canEdit, type VersionState } from "../../core/pipeline-rules";
import { rankModels, sceneCredits, usableModels, validatePick, type RegistryModel } from "../../core/router-rules";
import { BriefSchema, type Brief, type Caption, type RouterPick, type SceneDraft, type StoryboardDraft } from "../../core/schemas";
import { normalizeScenes, runtimeOf, validateStoryboard } from "../../core/storyboard-rules";
import { sceneRouterTags } from "../../core/vocab";
import { getAi, type AssetSummary, type IdeaContext, type RouterSceneInput } from "../ai";
import { config } from "../config";
import { inProjectScope } from "../usage";
import type { VoiceMode } from "../../core/text-plan";
import { effectiveVoiceMode } from "../voice/settings";
import { audit } from "../audit";
import { json, maybe, newId, one, q, tx, UserError } from "../db";
import { assetEligibility, factSourcesFor, getAssets, getBusiness, getLibraryStatus, getPins, getRegistry, registryMeta, type Asset } from "../repo";
import { businessContext, eligibleAssetSummaries } from "./context";
import { availableModels } from "./render";

export interface Project {
  id: string;
  business_id: string;
  title: string;
  original_prompt: string;
  improved_brief: Brief | null;
  brief_warnings: string[];
  clarifying_question: string | null;
  clarifying_answer: string | null;
  origin: "manual" | "suggested" | "auto";
  run_id: string | null;
  concept_id: string | null;
  current_version: number;
  status: string;
  failure_reason: string | null;
  deleted_at: Date | null;
  created_at: Date;
  updated_at: Date;
  /** "Create & post automatically" from the Create page; false for every other project. */
  autopilot?: boolean;
  /** With autopilot: false means "Let me watch it first" (made without stopping, posted by the owner). */
  autopilot_post?: boolean;
  /** Voiceover mode for this video; null follows the business default. */
  voice_mode: VoiceMode | null;
  /** Text style chosen for this video (restyle or advanced editor); null follows the business style. */
  text_style: Record<string, unknown> | null;
  music: Record<string, unknown> | null;
  /** This video's voice and mood (null follows the business voice). */
  voice: Record<string, unknown> | null;
  /** "Ask Rample": a planned change waiting for the owner's OK. */
  pending_edit: Record<string, unknown> | null;
  idea_context: { why?: string | null; rationale?: string | null; calendar?: { id: string; name?: string } | null; score?: number; breakdown?: Record<string, unknown>; post_date?: string };
}

export interface Version {
  id: string;
  project_id: string;
  version: number;
  parent_version: number | null;
  source: string;
  change_note: string;
  state: VersionState;
  approval_type: "person" | "policy" | null;
  approved_by: string | null;
  approved_at: Date | null;
  policy_approval_id: string | null;
  music_mood: string;
  rationale: string;
  runtime_s: number;
  estimated_credits: number;
  validation_warnings: string[];
  registry_version: number | null;
  caption: string;
  hashtags: string[];
  failure_reason: string | null;
  created_at: Date;
  qa_verdict: "pass" | "borderline" | "fail" | "error" | "skipped" | null;
  qa_detail: string | null;
}

export interface SceneRow {
  id: string;
  storyboard_version_id: string;
  scene_order: number;
  role: SceneDraft["role"];
  duration_s: number;
  background_asset_id: string;
  treatment: SceneDraft["treatment"];
  shot_type: SceneDraft["shot_type"];
  motion_prompt: string;
  model_prompt: string | null;
  subject_description: string | null;
  model_id: string | null;
  fallback_model_ids: string[];
  render_key: string | null;
  route_flag: string | null;
  render_status: string;
  clip_path: string | null;
  reused_from_scene_id: string | null;
  voiceover: string;
  voiceover_path: string | null;
  on_screen_text: string;
  est_credits: number;
  // v4
  detail_kind: SceneDraft["detail_kind"];
  detail_text: string | null;
  voiceover_hash: string | null;
  voiceover_ms: number | null;
  voice_status: "ok" | "none" | "builtin" | "failed" | null;
  voice_error: string | null;
}

export async function getProject(projectId: string, businessId?: string): Promise<Project> {
  const p = await maybe<Project>("SELECT * FROM projects WHERE id = $1 AND deleted_at IS NULL", [projectId]);
  if (!p || (businessId && p.business_id !== businessId)) throw new UserError("Project not found.");
  return p;
}

export async function getVersion(projectId: string, version: number): Promise<Version> {
  return one<Version>("SELECT * FROM storyboard_versions WHERE project_id = $1 AND version = $2", [projectId, version]);
}

export async function latestVersion(projectId: string): Promise<Version | null> {
  return maybe<Version>("SELECT * FROM storyboard_versions WHERE project_id = $1 ORDER BY version DESC LIMIT 1", [projectId]);
}

export async function getScenes(versionId: string): Promise<SceneRow[]> {
  return q<SceneRow>("SELECT * FROM scenes WHERE storyboard_version_id = $1 ORDER BY scene_order", [versionId]);
}

const toDraft = (s: SceneRow): SceneDraft => ({
  role: s.role,
  duration_s: Number(s.duration_s),
  background_asset_id: s.background_asset_id,
  treatment: s.treatment,
  shot_type: s.shot_type,
  motion_prompt: s.motion_prompt,
  subject_description: s.subject_description,
  voiceover: s.voiceover,
  on_screen_text: s.on_screen_text,
  detail_kind: s.detail_kind ?? "none",
});

// ---------------------------------------------------------------- brief

async function factSourcesForProject(p: Pick<Project, "business_id" | "origin" | "original_prompt" | "clarifying_answer"> & { idea_context?: Project["idea_context"] }): Promise<FactSources> {
  // Manual and suggested projects may also use the owner's own words; automatic runs may not.
  // Calendar items are sources inside their window, for the planned post date (AM4-15).
  const calendarDate = p.idea_context?.post_date ?? null;
  return p.origin === "auto"
    ? factSourcesFor(p.business_id, { calendarDate, today: calendarDate ?? undefined })
    : factSourcesFor(p.business_id, { ownerPrompt: p.original_prompt, clarifyingAnswer: p.clarifying_answer, calendarDate });
}

function ideaContextFor(p: Project): IdeaContext | null {
  const c = p.idea_context ?? {};
  if (!c.rationale && !c.calendar) return null;
  return { rationale: c.rationale ?? null, calendar_name: c.calendar?.name ?? null };
}

/** AM4-11: the storyboard tags each overlay; code verifies the tag against the sources and corrects it. */
async function verifyDetailKinds<T extends SceneDraft>(p: Project, brief: Brief, scenes: T[]): Promise<(T & { detail_text: string | null })[]> {
  const { detailSourcesFor } = await import("./assemble");
  const src: DetailSources = await detailSourcesFor({ ...p, improved_brief: brief }, await getBusiness(p.business_id));
  return scenes.map((s) => {
    const v = verifyDetail(s.detail_kind, s.on_screen_text, src);
    return { ...s, detail_kind: v.kind, detail_text: v.text };
  });
}

function briefFields(b: Brief) {
  return [
    { field: "brief.goal", text: b.goal },
    { field: "brief.offer", text: b.offer },
    { field: "brief.hook_idea", text: b.hook_idea },
    { field: "brief.call_to_action", text: b.call_to_action },
    ...b.must_include_facts.map((t, i) => ({ field: `brief.must_include_facts[${i}]`, text: t })),
  ];
}

/** Flags (does not block) any brief fact without a source (Section 6.1). */
async function briefWarnings(p: Project, brief: Brief): Promise<string[]> {
  const r = validateFacts(briefFields(brief), await factSourcesForProject(p));
  return r.ok ? [] : r.unsupported.map((u) => `${u.field}: "${u.raw}" has no source. Remove it or add it to your profile or an active promotion.`);
}

export async function createManualProject(input: { businessId: string; actor: string; prompt: string; origin?: "manual" | "suggested"; conceptId?: string | null; prefilledBrief?: Brief | null; deferBrief?: boolean }): Promise<Project> {
  const prompt = input.prompt.trim();
  if (!prompt && !input.prefilledBrief) throw new UserError("Describe the video in one line.");
  if (prompt.length > 500) throw new UserError("Keep the idea under 500 characters.");
  const lib = await getLibraryStatus(input.businessId);
  if (!lib.meetsMinimum) throw new UserError("Add more photos first: you need at least 6 tagged photos covering 4 different areas.");
  const id = newId("proj_");
  const title = (prompt || input.prefilledBrief?.goal || "New video").slice(0, 80);
  await q("INSERT INTO projects (id, business_id, title, original_prompt, origin, concept_id, status) VALUES ($1,$2,$3,$4,$5,$6,'brief')", [
    id,
    input.businessId,
    title,
    prompt,
    input.origin ?? "manual",
    input.conceptId ?? null,
  ]);
  await audit(input.actor, "project.created", "project", id, { origin: input.origin ?? "manual" });
  if (input.prefilledBrief) {
    await saveBrief(id, input.prefilledBrief, null);
  } else if (!input.deferBrief) {
    // With deferBrief the caller writes the brief in the background, so the request answers at once.
    await improveBrief(id);
  }
  return getProject(id);
}

async function saveBrief(projectId: string, brief: Brief, question: string | null) {
  const p = await getProject(projectId);
  const warnings = await briefWarnings(p, brief);
  await q("UPDATE projects SET improved_brief = $2, clarifying_question = $3, brief_warnings = $4, updated_at = now() WHERE id = $1", [projectId, json(brief), question, json(warnings)]);
}

export async function improveBrief(projectId: string): Promise<void> {
  return inProjectScope(projectId, () => improveBriefImpl(projectId));
}

async function improveBriefImpl(projectId: string): Promise<void> {
  const p = await getProject(projectId);
  const out = await getAi().improveBrief({
    prompt: p.original_prompt,
    business: await businessContext(p.business_id),
    assets: await eligibleAssetSummaries(p.business_id),
    clarifyingAnswer: p.clarifying_answer,
  });
  const brief = BriefSchema.parse(out.brief);
  // At most one clarifying question (Section 6.1).
  await saveBrief(projectId, brief, p.clarifying_answer ? null : out.clarifying_question);
}

export async function answerClarifying(projectId: string, businessId: string, actor: string, answer: string): Promise<void> {
  const p = await getProject(projectId, businessId);
  if (!p.clarifying_question) throw new UserError("There is no open question.");
  await q("UPDATE projects SET clarifying_answer = $2 WHERE id = $1", [projectId, answer.trim().slice(0, 500) || "(no answer)"]);
  await audit(actor, "brief.clarified", "project", projectId);
  await improveBrief(projectId);
}

export async function editBrief(projectId: string, businessId: string, actor: string, brief: Brief): Promise<void> {
  const p = await getProject(projectId, businessId);
  if (p.current_version > 0) throw new UserError("The storyboard already exists; revise it instead.");
  // Keep the typed facts built from the idea (AM4-14); the owner edits the text fields.
  const parsed: Brief = { ...BriefSchema.parse(brief), ...(p.improved_brief?.typed_facts ? { typed_facts: p.improved_brief.typed_facts } : {}) };
  await saveBrief(projectId, parsed, null);
  await audit(actor, "brief.edited", "project", projectId);
}

// ---------------------------------------------------------------- storyboard building

interface BuildResult {
  draft: Omit<StoryboardDraft, "scenes"> & { scenes: (SceneDraft & { detail_text: string | null })[] };
  warnings: string[];
  caption: Caption;
}

async function checkDraft(p: Project, brief: Brief, draft: StoryboardDraft, sources: FactSources): Promise<{ errors: string[]; warnings: string[]; scenes: (SceneDraft & { detail_text: string | null })[] }> {
  const scenes = await verifyDetailKinds(p, brief, normalizeScenes(draft.scenes.map((s) => ({ ...s, detail_kind: s.detail_kind ?? "none" }))));
  const rules = validateStoryboard(scenes, { assets: await assetEligibility(p.business_id), brief, voiceMode: effectiveVoiceMode(p.voice_mode, (await getBusiness(p.business_id)).voice) });
  const facts = validateFacts(
    scenes.flatMap((s, i) => [
      { field: `scene ${i + 1} voiceover`, text: s.voiceover },
      { field: `scene ${i + 1} on-screen text`, text: s.on_screen_text },
    ]),
    sources,
  );
  const errors = [...rules.errors];
  if (!facts.ok) errors.push(`Fact check: ${describeUnsupported(facts.unsupported)}`);
  if (p.origin === "auto" && scenes[0] && !config.preProduction) {
    // Variety (AM4-16): the hook photo is not one of the last min(3, eligible photos - 1) automatic primary photos, counted in videos.
    const recent = await q<{ background_asset_id: string }>(
      `SELECT s.background_asset_id FROM projects pr JOIN storyboard_versions v ON v.project_id = pr.id JOIN scenes s ON s.storyboard_version_id = v.id
       WHERE pr.business_id = $1 AND pr.origin = 'auto' AND pr.id <> $2 AND s.scene_order = 1 AND v.state <> 'draft'
       ORDER BY v.created_at DESC LIMIT 3`,
      [p.business_id, p.id],
    );
    const eligibleCount = (await assetEligibility(p.business_id)).filter((a) => a.eligible).length;
    if (primaryPhotoBlocked(scenes[0].background_asset_id, recent.map((r) => r.background_asset_id), eligibleCount))
      errors.push(`Scene 1 uses photo ${scenes[0].background_asset_id}, which was the primary photo of one of the last few automatic videos. Use a different photo for the hook.`);
  }
  return { errors, warnings: rules.warnings, scenes };
}

/**
 * AM4-12: the caption gets the owner's preferences as tagged data, then code
 * enforces them: the signature is appended once, always-include hashtags are
 * merged and the total capped, a banned phrase triggers one regeneration and
 * then a plain fallback, and the fact validator checks the whole caption.
 */
async function writeCaption(p: Project, brief: Brief, scenes: SceneDraft[], sources: FactSources, opts: { instruction?: string | null } = {}): Promise<{ caption: Caption; warning?: string }> {
  const ai = getAi();
  const business = await businessContext(p.business_id);
  const b = await getBusiness(p.business_id);
  const prefs = normalizeCaptionPrefs(b.caption_prefs);
  let feedback: string[] | undefined;
  let lastProblem = "";
  let factFailed = false;
  for (let attempt = 0; attempt < 2; attempt++) {
    const c = await ai.caption({ brief, business, scenes, feedback, prefs, instruction: opts.instruction ?? null, context: ideaContextFor(p) });
    const shaped = applyCaptionPrefs(c.caption, c.hashtags, prefs);
    const banned = findBanned(`${shaped.caption} ${shaped.hashtags.join(" ")}`, prefs.banned);
    const r = validateFacts([{ field: "caption", text: shaped.caption }, { field: "hashtags", text: shaped.hashtags.join(" ") }], sources);
    const narrates = describesFrame(shaped.caption);
    if (r.ok && !banned.length && !narrates) return { caption: shaped };
    factFailed = !r.ok;
    feedback = [
      ...(r.ok ? [] : [describeUnsupported(r.unsupported)]),
      ...(banned.length ? [`the caption uses ${banned.map((x) => `"${x}"`).join(", ")}, which the owner never wants used`] : []),
      ...(narrates ? ["the caption describes what is in the video; speak to the viewer instead (what they get, why it matters, what to do)"] : []),
    ];
    lastProblem = feedback.join("; ");
  }
  if (p.origin === "auto" && factFailed) throw new ValidationFailure([`Caption failed the fact check twice: ${lastProblem}`]);
  const safeTags = ["#smallbusiness", "#shoplocal"].filter((t) => !findBanned(t.slice(1), prefs.banned).length);
  const plain = applyCaptionPrefs(fallbackCaption(business.name, brief.call_to_action), safeTags, { ...prefs, banned: [] });
  // The fallback must also be clean; if the signature itself breaks a rule, drop it.
  const plainOk = validateFacts([{ field: "caption", text: plain.caption }], sources).ok && !findBanned(plain.caption, prefs.banned).length;
  const fallback = plainOk ? plain : applyCaptionPrefs(fallbackCaption(business.name, brief.call_to_action), safeTags, { ...prefs, signature: "", banned: [] });
  return { caption: fallback, warning: factFailed || /never wants/.test(lastProblem) ? "The suggested caption broke one of your caption rules, so a plain caption was used. Edit it before posting." : "The suggested caption described the video instead of talking to viewers, so a plain caption was used. Edit it before posting." };
}

/** AM4-12: "Regenerate caption" with an optional one-line instruction; a new Claude call billed to the project. */
export async function regenerateCaption(projectId: string, businessId: string, actor: string, instruction: string): Promise<void> {
  return inProjectScope(projectId, async () => {
    const p = await getProject(projectId, businessId);
    const latest = await latestVersion(projectId);
    if (!latest || !p.improved_brief) throw new UserError("There is no storyboard yet.");
    const fv = await maybe<{ id: string; publish_state: string; storyboard_version_id: string }>("SELECT id, publish_state, storyboard_version_id FROM final_videos WHERE project_id = $1 ORDER BY created_at DESC LIMIT 1", [projectId]);
    if (fv?.publish_state === "posted") throw new UserError("This video is already posted.");
    const scenes = (await getScenes(fv?.storyboard_version_id ?? latest.id)).map(toDraft);
    const r = await writeCaption(p, p.improved_brief, scenes, await factSourcesForProject(p), { instruction: instruction.trim().slice(0, 200) || null });
    await q("UPDATE storyboard_versions SET caption = $2, hashtags = $3 WHERE id = $1", [fv?.storyboard_version_id ?? latest.id, r.caption.caption, json(r.caption.hashtags)]);
    if (fv) await q("UPDATE final_videos SET caption = $2, hashtags = $3 WHERE id = $1", [fv.id, r.caption.caption, json(r.caption.hashtags)]);
    await audit(actor, "caption.regenerated", "project", projectId, { instruction, warning: r.warning ?? null });
    if (r.warning) throw new UserError(r.warning);
  });
}

export class ValidationFailure extends Error {
  constructor(public errors: string[]) {
    super(errors.join(" "));
  }
}

/**
 * Draft (or revise), validate in code, and regenerate once on failure
 * (Sections 6.2 and 6.5). A second failure throws ValidationFailure.
 */
async function buildDraft(p: Project, brief: Brief, produce: (feedback?: string[]) => Promise<StoryboardDraft>): Promise<BuildResult> {
  const sources = await factSourcesForProject(p);
  let feedback: string[] | undefined;
  // A valid draft whose words narrate the picture is kept in case the rewrite fails validation.
  let valid: { draft: StoryboardDraft; check: Awaited<ReturnType<typeof checkDraft>> } | null = null;
  const finish = async (draft: StoryboardDraft, check: Awaited<ReturnType<typeof checkDraft>>): Promise<BuildResult> => {
    const cap = await writeCaption(p, brief, check.scenes, sources);
    return { draft: { ...draft, scenes: check.scenes }, warnings: cap.warning ? [...check.warnings, cap.warning] : check.warnings, caption: cap.caption };
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    const draft = await produce(feedback);
    const check = await checkDraft(p, brief, draft, sources);
    if (check.errors.length === 0) {
      // Words that narrate the picture instead of speaking to the viewer get one rewrite.
      const talk = attempt === 0 ? frameTalkProblems(check.scenes) : [];
      if (!talk.length) return finish(draft, check);
      valid = { draft, check };
      feedback = talk;
      continue;
    }
    if (valid) return finish(valid.draft, valid.check);
    feedback = check.errors;
  }
  throw new ValidationFailure(feedback ?? ["Storyboard failed validation."]);
}

// ---------------------------------------------------------------- routing

interface RoutedScene extends SceneDraft {
  detail_text: string | null;
  scene_order: number;
  model_id: string | null;
  fallback_model_ids: string[];
  model_prompt: string | null;
  route_flag: string | null;
  est_credits: number;
  reused_from_scene_id: string | null;
  clip_path: string | null;
  decision: { model_id: string | null; reason: string; fallback: string[]; confidence: "high" | "medium" | "low"; source: "claude" | "pin" | "reused" | "rules"; flagged: boolean; flag_reason: string | null; attempts: number } | null;
}

const sameRouteInputs = (a: SceneDraft, b: SceneDraft) =>
  a.treatment === b.treatment && a.background_asset_id === b.background_asset_id && Number(a.duration_s) === Number(b.duration_s) && a.shot_type === b.shot_type && a.motion_prompt === b.motion_prompt;

const UNSAFE_MODEL_PROMPT = /\b(show|render|display|write|add|spell)\b[^.]{0,30}\b(text|logo|price|words|letters|caption|title)\b|\$\s?\d/i;

/**
 * Routes each animated scene (Section 5): reuse unchanged scenes (FR-14), apply
 * ops pins (FR-15), ask Claude for the rest, validate every pick against the
 * registry (FR-13) and re-request once, then fall back to the rule ranker with
 * the decision flagged to ops. Claude does not guess: a scene with no usable
 * model is flagged and goes to a person; it is never turned into a still photo.
 */
async function routeScenes(brief: Brief, scenes: (SceneDraft & { detail_text?: string | null })[], assets: Asset[], previous: SceneRow[] | null): Promise<RoutedScene[]> {
  // Only models whose provider has an API key and still has credits can be picked.
  const registry = await availableModels();
  const usable = usableModels(registry);
  const pins = await getPins();
  const assetMap = new Map(assets.map((a) => [a.id, a]));
  const out: RoutedScene[] = scenes.map((s, i) => ({ ...s, detail_text: s.detail_text ?? null, scene_order: i + 1, model_id: null, fallback_model_ids: [], model_prompt: null, route_flag: null, est_credits: 0, reused_from_scene_id: null, clip_path: null, decision: null }));
  const tagsFor = (s: SceneDraft) => {
    const a = assetMap.get(s.background_asset_id);
    return sceneRouterTags({ shotType: s.shot_type, area: a?.area, angle: a?.angle, facesVisible: a?.faces_visible, textVisible: a?.text_visible, motionTags: a?.motion_tags, subjectDescription: s.subject_description, motionPrompt: s.motion_prompt });
  };
  const fill = (r: RoutedScene, m: RegistryModel | undefined) => {
    r.est_credits = m ? sceneCredits(m, Number(r.duration_s)) : 0;
  };
  const tagged = (r: RoutedScene) => ({ ...r, tags: tagsFor(r) });
  const toClaude: RoutedScene[] = [];
  for (const r of out) {
    const prev = previous?.find((p) => p.scene_order === r.scene_order && sameRouteInputs(toDraft(p), r) && p.model_id);
    if (prev && validatePick(prev.model_id, tagged(r), registry).ok) {
      r.model_id = prev.model_id;
      r.fallback_model_ids = prev.fallback_model_ids.filter((f) => validatePick(f, tagged(r), registry).ok);
      r.model_prompt = prev.model_prompt;
      if (prev.render_status === "done" && prev.clip_path) {
        // FR-22: an unchanged, already-rendered scene is reused, not re-rendered.
        r.reused_from_scene_id = prev.reused_from_scene_id ?? prev.id;
        r.clip_path = prev.clip_path;
      }
      r.decision = { model_id: r.model_id, reason: "Scene unchanged from the previous version; routing reused.", fallback: r.fallback_model_ids, confidence: "high", source: "reused", flagged: false, flag_reason: null, attempts: 0 };
      fill(r, registry.find((m) => m.model_id === r.model_id));
      if (r.clip_path) r.est_credits = 0;
      continue;
    }
    const pin = pins.find((p) => p.shot_type === r.shot_type);
    if (pin && validatePick(pin.model_id, tagged(r), registry).ok) {
      const ranked = rankModels({ scene_order: r.scene_order, duration_s: Number(r.duration_s), shot_type: r.shot_type, treatment: "animate", tags: tagsFor(r) }, registry);
      const fb = pin.fallback_model_id && validatePick(pin.fallback_model_id, tagged(r), registry).ok ? pin.fallback_model_id : ranked.find((m) => m.model_id !== pin.model_id)?.model_id;
      r.model_id = pin.model_id;
      r.fallback_model_ids = fb ? [fb] : []; // a pinned scene gets one automatic fallback
      r.model_prompt = null; // Claude does not write a model_prompt for pinned scenes
      r.decision = { model_id: pin.model_id, reason: `Pinned by ops for ${r.shot_type} shots.`, fallback: r.fallback_model_ids, confidence: "high", source: "pin", flagged: false, flag_reason: null, attempts: 0 };
      fill(r, registry.find((m) => m.model_id === pin.model_id));
      continue;
    }
    toClaude.push(r);
  }

  if (toClaude.length) {
    const inputs: RouterSceneInput[] = toClaude.map((r) => {
      const a = assetMap.get(r.background_asset_id);
      const photo: AssetSummary | null = a
        ? { id: a.id, area: a.area, angle: a.angle, subject: a.subject, people_visible: a.people_visible, faces_visible: a.faces_visible, text_visible: a.text_visible, animation_suitability: a.animation_suitability, motion_tags: a.motion_tags }
        : null;
      return { scene_order: r.scene_order, role: r.role, duration_s: Number(r.duration_s), shot_type: r.shot_type, motion_prompt: r.motion_prompt, subject_description: r.subject_description, tags: tagsFor(r), photo };
    });
    const ai = getAi();
    const pending = new Map(inputs.map((i) => [i.scene_order, i]));
    const accepted = new Map<number, { pick: RouterPick; attempts: number }>();
    let feedback: string[] | undefined;
    for (let attempt = 1; attempt <= 2 && pending.size > 0; attempt++) {
      let result: RouterPick[] = [];
      try {
        result = (await ai.route({ brief, scenes: [...pending.values()], models: usable, feedback })).decisions;
      } catch (e) {
        feedback = [`Router call failed: ${String(e)}`];
        continue;
      }
      feedback = [];
      for (const input of [...pending.values()]) {
        const pick = result.find((d) => d.scene_order === input.scene_order);
        if (!pick) {
          feedback.push(`scene ${input.scene_order}: no decision returned`);
          continue;
        }
        if (pick.model_id === null) {
          // Claude says nothing fits; do not guess.
          accepted.set(input.scene_order, { pick, attempts: attempt });
          pending.delete(input.scene_order);
          continue;
        }
        const v = validatePick(pick.model_id, input, registry);
        if (!v.ok) {
          feedback.push(`scene ${input.scene_order}: ${v.error}`);
          continue;
        }
        accepted.set(input.scene_order, { pick, attempts: attempt });
        pending.delete(input.scene_order);
      }
    }
    for (const r of toClaude) {
      const input = inputs.find((i) => i.scene_order === r.scene_order)!;
      const ranked = rankModels({ scene_order: r.scene_order, duration_s: Number(r.duration_s), shot_type: r.shot_type, treatment: "animate", tags: input.tags }, registry);
      const acc = accepted.get(r.scene_order);
      if (acc && acc.pick.model_id) {
        const fallbacks = acc.pick.fallback.filter((f) => f !== acc.pick.model_id && validatePick(f, tagged(r), registry).ok);
        if (fallbacks.length === 0) {
          const alt = ranked.find((m) => m.model_id !== acc.pick.model_id);
          if (alt) fallbacks.push(alt.model_id);
        }
        const mp = acc.pick.model_prompt?.trim();
        r.model_id = acc.pick.model_id;
        r.fallback_model_ids = fallbacks;
        r.model_prompt = mp && /background/i.test(mp) && !UNSAFE_MODEL_PROMPT.test(mp) ? mp : r.motion_prompt;
        const low = acc.pick.confidence === "low";
        r.decision = { model_id: r.model_id, reason: acc.pick.reason, fallback: fallbacks, confidence: acc.pick.confidence, source: "claude", flagged: low, flag_reason: low ? "Router confidence is low" : null, attempts: acc.attempts };
        r.route_flag = low ? "low_confidence" : null;
        fill(r, registry.find((m) => m.model_id === r.model_id));
      } else if (ranked.length && !(acc && acc.pick.model_id === null)) {
        // Claude's picks failed validation twice: use the rule ranker and flag it to ops.
        r.model_id = ranked[0].model_id;
        r.fallback_model_ids = ranked.slice(1, 3).map((m) => m.model_id);
        r.model_prompt = r.motion_prompt;
        r.decision = { model_id: r.model_id, reason: `Rule-based pick after invalid router output (${(feedback ?? []).join("; ") || "no valid pick"}).`, fallback: r.fallback_model_ids, confidence: "low", source: "rules", flagged: true, flag_reason: "Router output failed validation twice", attempts: 2 };
        r.route_flag = "router_invalid";
        fill(r, ranked[0]);
      } else {
        // No usable model: flag it; the render service sends the scene to a person.
        const reason = acc?.pick.reason ?? "No usable model passes the hard constraints for this scene.";
        r.model_id = null;
        r.fallback_model_ids = [];
        r.model_prompt = null;
        r.decision = { model_id: null, reason, fallback: [], confidence: "low", source: acc ? "claude" : "rules", flagged: true, flag_reason: "No usable model for this scene; sent to review", attempts: acc?.attempts ?? 2 };
        r.route_flag = "no_usable_model";
      }
    }
  }
  return out;
}

async function persistVersion(input: {
  project: Project;
  source: "generated" | "chat" | "inline" | "sent_back" | "editor";
  changeNote: string;
  parent: number | null;
  draft: StoryboardDraft;
  routed: RoutedScene[];
  warnings: string[];
  caption: Caption;
  actor: string;
  state: VersionState;
}): Promise<Version> {
  const meta = await registryMeta();
  const versionId = newId("ver_");
  const runtime = runtimeOf(input.routed);
  const estimate = Math.round(input.routed.reduce((s, r) => s + r.est_credits, 0) * 100) / 100;
  await tx(async (t) => {
    const cur = await t.query<{ v: number }>("SELECT COALESCE(MAX(version), 0) AS v FROM storyboard_versions WHERE project_id = $1", [input.project.id]);
    const version = Number(cur[0].v) + 1;
    await t.query(
      `INSERT INTO storyboard_versions (id, project_id, version, parent_version, source, change_note, state, music_mood, rationale, runtime_s, estimated_credits,
         validation_warnings, registry_version, caption, hashtags)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
      [versionId, input.project.id, version, input.parent, input.source, input.changeNote, input.state, input.draft.music_mood, input.draft.rationale, runtime, estimate, json(input.warnings), meta.global_version, input.caption.caption, json(input.caption.hashtags)],
    );
    for (const r of input.routed) {
      const sceneId = newId("scene_");
      await t.query(
        `INSERT INTO scenes (id, storyboard_version_id, scene_order, role, duration_s, background_asset_id, treatment, shot_type,
           motion_prompt, model_prompt, subject_description, model_id, fallback_model_ids, route_flag, render_status, clip_path, reused_from_scene_id,
           voiceover, on_screen_text, est_credits, detail_kind, detail_text)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)`,
        [
          sceneId, versionId, r.scene_order, r.role, r.duration_s, r.background_asset_id, r.treatment, r.shot_type,
          r.motion_prompt, r.model_prompt, r.subject_description, r.model_id, json(r.fallback_model_ids), r.route_flag,
          r.clip_path ? "done" : "pending", r.clip_path, r.reused_from_scene_id, r.voiceover, r.on_screen_text, r.est_credits, r.detail_kind ?? "none", r.detail_text ?? null,
        ],
      );
      if (r.decision) {
        await t.query(
          `INSERT INTO router_decisions (id, scene_id, storyboard_version_id, model_id, reason, fallback, confidence, registry_version, source, flagged, flag_reason, attempts)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
          [newId("rd_"), sceneId, versionId, r.decision.model_id, r.decision.reason, json(r.decision.fallback), r.decision.confidence, meta.global_version, r.decision.source, r.decision.flagged, r.decision.flag_reason, Math.max(1, r.decision.attempts)],
        );
      }
    }
    await t.query("UPDATE projects SET current_version = $2, status = 'storyboard', updated_at = now() WHERE id = $1", [input.project.id, version]);
  });
  const v = await one<Version>("SELECT * FROM storyboard_versions WHERE id = $1", [versionId]);
  await audit(input.actor, "storyboard.version_created", "storyboard_version", versionId, { project: input.project.id, version: v.version, source: input.source, estimate });
  return v;
}

export async function generateStoryboard(projectId: string, actor: string): Promise<Version> {
  return inProjectScope(projectId, () => generateStoryboardImpl(projectId, actor));
}

async function generateStoryboardImpl(projectId: string, actor: string): Promise<Version> {
  const p = await getProject(projectId);
  if (!p.improved_brief) throw new UserError("Write the brief first.");
  if (p.current_version > 0) throw new UserError("This project already has a storyboard.");
  const ai = getAi();
  const business = await businessContext(p.business_id);
  const assets = await eligibleAssetSummaries(p.business_id);
  const concept = p.concept_id ? await maybe<{ suggested_asset_ids: string[] }>("SELECT suggested_asset_ids FROM concepts WHERE id = $1", [p.concept_id]) : null;
  const suggestedAssetIds = concept?.suggested_asset_ids ?? [];
  const built = await buildDraft(p, p.improved_brief, (feedback) => ai.draftStoryboard({ brief: p.improved_brief!, business, assets, suggestedAssetIds, feedback, context: ideaContextFor(p) }));
  const routed = await routeScenes(p.improved_brief, built.draft.scenes, await getAssets(p.business_id), null);
  if (built.draft.title) await q("UPDATE projects SET title = $2 WHERE id = $1 AND origin <> 'manual'", [projectId, built.draft.title.slice(0, 80)]);
  return persistVersion({ project: p, source: "generated", changeNote: "First draft", parent: null, draft: built.draft, routed, warnings: built.warnings, caption: built.caption, actor, state: "draft" });
}

async function assertEditable(p: Project): Promise<Version> {
  const latest = await latestVersion(p.id);
  const e = canEdit(latest);
  if (!e.ok || !latest) throw new UserError(e.reason ?? "This storyboard cannot be edited.");
  return latest;
}

/** FR-8: inline chat edit creates a new version; only changed scenes are re-routed (FR-14). */
export async function reviseByChat(projectId: string, businessId: string, actor: string, instruction: string): Promise<Version> {
  return inProjectScope(projectId, () => reviseByChatImpl(projectId, businessId, actor, instruction));
}

async function reviseByChatImpl(projectId: string, businessId: string, actor: string, instruction: string): Promise<Version> {
  const p = await getProject(projectId, businessId);
  const latest = await assertEditable(p);
  if (!instruction.trim()) throw new UserError("Describe the change.");
  const prevScenes = await getScenes(latest.id);
  const current: StoryboardDraft = { title: p.title, music_mood: latest.music_mood, rationale: latest.rationale, scenes: prevScenes.map(toDraft) };
  const ai = getAi();
  const business = await businessContext(p.business_id);
  const assets = await eligibleAssetSummaries(p.business_id);
  let note = "";
  const built = await buildDraft(p, p.improved_brief!, async (feedback) => {
    const r = await ai.reviseStoryboard({ brief: p.improved_brief!, business, assets, current, instruction: instruction.slice(0, 1000), feedback, context: ideaContextFor(p) });
    note = r.change_note;
    return r;
  });
  const routed = await routeScenes(p.improved_brief!, built.draft.scenes, await getAssets(p.business_id), prevScenes);
  return persistVersion({ project: p, source: "chat", changeNote: note || instruction.slice(0, 200), parent: latest.version, draft: built.draft, routed, warnings: built.warnings, caption: built.caption, actor, state: "revised" });
}

export interface InlineEdit {
  scene_order: number;
  voiceover?: string;
  on_screen_text?: string;
  duration_s?: number;
  background_asset_id?: string;
  treatment?: SceneDraft["treatment"];
  motion_prompt?: string;
}

/** FR-8: direct line edits. Validated in code; no Claude call except routing changed scenes. */
export async function reviseInline(projectId: string, businessId: string, actor: string, edits: InlineEdit[]): Promise<Version> {
  return inProjectScope(projectId, () => reviseInlineImpl(projectId, businessId, actor, edits));
}

async function reviseInlineImpl(projectId: string, businessId: string, actor: string, edits: InlineEdit[]): Promise<Version> {
  const p = await getProject(projectId, businessId);
  const latest = await assertEditable(p);
  const prevScenes = await getScenes(latest.id);
  const scenes = prevScenes.map((s) => {
    const e = edits.find((x) => x.scene_order === s.scene_order);
    const d = toDraft(s);
    if (!e) return d;
    const next: SceneDraft = {
      ...d,
      voiceover: e.voiceover ?? d.voiceover,
      on_screen_text: e.on_screen_text ?? d.on_screen_text,
      duration_s: e.duration_s ?? d.duration_s,
      background_asset_id: e.background_asset_id ?? d.background_asset_id,
      treatment: e.treatment ?? d.treatment,
      motion_prompt: e.motion_prompt ?? d.motion_prompt,
    };
    if (!next.motion_prompt.trim()) next.motion_prompt = "Gentle, natural motion in the scene with a slow camera move.";
    return next;
  });
  const sources = await factSourcesForProject(p);
  const check = await checkDraft(p, p.improved_brief!, { title: p.title, music_mood: latest.music_mood, rationale: latest.rationale, scenes }, sources);
  if (check.errors.length) throw new ValidationFailure(check.errors);
  const changed = edits.map((e) => `scene ${e.scene_order}`).join(", ");
  const routed = await routeScenes(p.improved_brief!, check.scenes, await getAssets(p.business_id), prevScenes);
  const caption = { caption: latest.caption, hashtags: latest.hashtags };
  const capCheck = validateFacts([{ field: "caption", text: caption.caption }], sources);
  const warnings = capCheck.ok ? check.warnings : [...check.warnings, "The caption states a fact with no source; edit it before posting."];
  return persistVersion({
    project: p,
    source: "inline",
    changeNote: `Edited ${changed}`,
    parent: latest.version,
    draft: { title: p.title, music_mood: latest.music_mood, rationale: latest.rationale, scenes: check.scenes },
    routed,
    warnings,
    caption,
    actor,
    state: "revised",
  });
}

/**
 * Approval (FR-18, FR-19, FR-35). One button; only the latest version, and
 * credits are spent only from here. The owner approves the estimated credits.
 */
export async function approveVersion(projectId: string, businessId: string, versionNumber: number, userId: string): Promise<Version> {
  const p = await getProject(projectId, businessId);
  if (p.origin === "auto") throw new UserError("Automatic projects are approved by policy, not here.");
  const v = await getVersion(projectId, versionNumber);
  const latest = await latestVersion(projectId);
  const ok = canApprove(v, latest?.version ?? 0);
  if (!ok.ok) throw new UserError(ok.reason!);
  // Re-validate against the library as it is now (a photo may have been deleted).
  const check = validateStoryboard((await getScenes(v.id)).map(toDraft), { assets: await assetEligibility(p.business_id), brief: p.improved_brief, voiceMode: effectiveVoiceMode(p.voice_mode, (await getBusiness(p.business_id)).voice) });
  if (check.errors.length) throw new ValidationFailure(check.errors);
  await q("UPDATE storyboard_versions SET state = 'approved', approval_type = 'person', approved_by = $2, approved_at = now() WHERE id = $1 AND state IN ('draft','revised')", [v.id, userId]);
  const approved = await one<Version>("SELECT * FROM storyboard_versions WHERE id = $1", [v.id]);
  await audit(userId, "storyboard.approved", "storyboard_version", v.id, { approval_type: "person", estimated_credits: v.estimated_credits });
  const { startRender } = await import("./render");
  await startRender(approved.id, userId);
  return one<Version>("SELECT * FROM storyboard_versions WHERE id = $1", [v.id]);
}

/** Used by automatic runs: build version 1 from a concept-derived brief. Throws ValidationFailure to skip the run. */
export async function buildAutomaticVersion(projectId: string): Promise<Version> {
  return generateStoryboard(projectId, "automation");
}

export { toDraft };

/** One scene change from the advanced editor. Undefined fields stay as they are. */
export interface EditorSceneChange {
  scene_order: number;
  voiceover?: string;
  on_screen_text?: string;
  duration_s?: number;
  motion_prompt?: string;
  background_asset_id?: string;
  /** Re-animate this scene as it is, for a fresh take. */
  redo?: boolean;
}

/** True when the change alters what the scene looks like, so its clip must be re-animated. */
export function changesPicture(base: Pick<SceneRow, "duration_s" | "motion_prompt" | "background_asset_id">, c: EditorSceneChange): boolean {
  return Boolean(
    c.redo ||
      (c.duration_s !== undefined && Number(c.duration_s) !== Number(base.duration_s)) ||
      (c.motion_prompt !== undefined && c.motion_prompt.trim() !== base.motion_prompt.trim() && !base.motion_prompt.startsWith(c.motion_prompt.trim())) ||
      (c.background_asset_id !== undefined && c.background_asset_id !== base.background_asset_id),
  );
}

/**
 * Advanced editor: a new version made from a finished one, approved by the owner.
 * Every scene whose picture is unchanged keeps its animated clip (no render, no
 * credits): text, captions and voiceover are a layer drawn on top at assembly.
 * Only scenes with a new description, photo or duration, or a "redo", are
 * re-animated. The caller starts the render (render.ts startRender).
 */
export async function editRenderedVersion(projectId: string, businessId: string, actor: string, baseVersionId: string, changes: EditorSceneChange[], opts: { note: string; caption?: Caption }): Promise<{ version: Version; rerender: number[] }> {
  return inProjectScope(projectId, async () => {
    const p = await getProject(projectId, businessId);
    if (!p.improved_brief) throw new UserError("This video has no brief, so it cannot be edited here.");
    const base = await one<Version>("SELECT * FROM storyboard_versions WHERE id = $1 AND project_id = $2", [baseVersionId, projectId]);
    const prevScenes = await getScenes(base.id);
    for (const c of changes) if (!prevScenes.some((s) => s.scene_order === c.scene_order)) throw new UserError(`There is no scene ${c.scene_order}.`);
    const redo = new Set(changes.filter((c) => c.redo).map((c) => c.scene_order));
    const scenes = prevScenes.map((s) => {
      const d = toDraft(s);
      const c = changes.find((x) => x.scene_order === s.scene_order);
      if (!c) return d;
      return {
        ...d,
        voiceover: c.voiceover ?? d.voiceover,
        on_screen_text: c.on_screen_text ?? d.on_screen_text,
        duration_s: c.duration_s ?? d.duration_s,
        motion_prompt: c.motion_prompt?.trim() ? c.motion_prompt.trim().slice(0, 600) : d.motion_prompt,
        background_asset_id: c.background_asset_id ?? d.background_asset_id,
      };
    });
    const sources = await factSourcesForProject(p);
    const check = await checkDraft(p, p.improved_brief, { title: p.title, music_mood: base.music_mood, rationale: base.rationale, scenes }, sources);
    if (check.errors.length) throw new ValidationFailure(check.errors);
    const routed = await routeScenes(p.improved_brief, check.scenes, await getAssets(p.business_id), prevScenes);
    const registry = await getRegistry();
    for (const r of routed) {
      if (!redo.has(r.scene_order)) continue;
      // A fresh take: same scene, no clip reuse; only this scene spends credits.
      r.clip_path = null;
      r.reused_from_scene_id = null;
      const m = registry.find((x) => x.model_id === r.model_id);
      r.est_credits = m ? sceneCredits(m, Number(r.duration_s)) : 0;
    }
    const caption = opts.caption ?? { caption: base.caption, hashtags: base.hashtags };
    const version = await persistVersion({
      project: p,
      source: "editor",
      changeNote: opts.note.slice(0, 300),
      parent: base.version,
      draft: { title: p.title, music_mood: base.music_mood, rationale: base.rationale, scenes: check.scenes },
      routed,
      warnings: check.warnings,
      caption,
      actor,
      state: "revised",
    });
    const rerender = routed.filter((r) => !r.clip_path).map((r) => r.scene_order);
    await q("UPDATE storyboard_versions SET state = 'approved', approval_type = 'person', approved_by = $2, approved_at = now() WHERE id = $1", [version.id, actor]);
    // No scene re-animated: the visual check of the clips still holds.
    if (!rerender.length) await q("UPDATE storyboard_versions SET qa_verdict = $2, qa_detail = $3 WHERE id = $1", [version.id, base.qa_verdict, base.qa_detail]);
    await audit(actor, "editor.version", "storyboard_version", version.id, { base: base.version, rerender, note: opts.note.slice(0, 200) });
    return { version: await one<Version>("SELECT * FROM storyboard_versions WHERE id = $1", [version.id]), rerender };
  });
}
