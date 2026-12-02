// Claude orchestration (PRD Sections 5 and 6). Claude only produces text and
// JSON; it never receives provider tools (FR-20, FR-31.16).
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { z } from "zod";
import {
  BriefResultSchema,
  CaptionSchema,
  ConceptListSchema,
  PhotoTagsSchema,
  RevisionSchema,
  RouterOutputSchema,
  StoryboardDraftSchema,
  TieBreakSchema,
  VisualQaSchema,
  type TieBreak,
  type VisualQa,
  type Brief,
  type BriefResult,
  type Caption,
  type ConceptDraft,
  type PhotoTags,
  type Revision,
  type RouterOutput,
  type SceneDraft,
  type StoryboardDraft,
  EditPlanSchema,
  type EditPlan,
} from "../../core/schemas";
import { registryAsText, type RegistryModel } from "../../core/router-rules";
import { config } from "../config";
import { BRIEF_SYSTEM, CAPTION_SYSTEM, CONCEPT_SYSTEM, EDIT_SYSTEM, ownerData, QA_SYSTEM, REVISE_SYSTEM, ROUTER_SYSTEM, STORYBOARD_SYSTEM, TAGGER_SYSTEM, TIEBREAK_SYSTEM } from "./prompts";
import type { CaptionPrefs } from "../../core/caption-prefs";
import { mockAi } from "./mock";
import { recordClaudeUsage } from "../usage";

export interface BusinessContext {
  name: string;
  business_type: string;
  audience: string;
  extra_facts: string;
  services: { name: string; price: string }[];
  tone: string;
  address: string;
  booking_link: string;
  promotions: { id: string; offer_text: string; price: string; valid_days: string[]; start_date: string; end_date: string | null }[];
  // v4 (AM4-14, Q17)
  hours: string;
  phone: string;
}

/** Why the idea was chosen, passed to the storyboard and caption so the video stays consistent (AM4-14). */
export interface IdeaContext {
  rationale: string | null;
  calendar_name: string | null;
}

export interface CalendarForAi {
  id: string;
  name: string;
  kind: string;
  start: string;
  end: string;
  notes: string;
  days_until: number;
}

export interface QaSceneInput {
  scene_order: number;
  subject: string;
  /** The source crop photo, then 3 frames of the raw clip (15%, 50%, 85%). */
  sourceJpegBase64: string;
  framesJpegBase64: string[];
}

export interface AssetSummary {
  id: string;
  area: string | null;
  angle: string | null;
  subject: string;
  people_visible: boolean;
  faces_visible: boolean;
  text_visible: boolean;
  animation_suitability: string;
  motion_tags: string[];
}

export interface RouterSceneInput {
  scene_order: number;
  role: string;
  duration_s: number;
  shot_type: string;
  motion_prompt: string;
  subject_description: string | null;
  tags: string[];
  photo: AssetSummary | null;
}

export interface HistoryForConcepts {
  concept_type: string;
  hook: string;
  primary_asset_id: string | null;
  created_at: string;
}

/** What the advanced editor shows Claude about a finished video. */
export interface EditableVideo {
  voice_mode: "continuous" | "per_scene";
  caption: string;
  hashtags: string[];
  text_style: Record<string, unknown>;
  scenes: { scene_order: number; role: string; duration_s: number; voiceover: string; on_screen_text: string; description: string; background_asset_id: string }[];
  /** The voice this video is read with, and the voices and moods it can use. */
  voice?: { current: { voice_id: string; name: string; style: string; speed: number }; voices: { voice_id: string; name: string; description: string }[]; moods: string[] };
  /** The music this video used and the tracks the owner can pick from. */
  music?: { current: Record<string, unknown> | null; tracks: { track_id: string; title: string; mood: string | null; kind: string }[] };
}

export interface Ai {
  tagPhoto(input: { imageBase64: string; mediaType: "image/jpeg" | "image/png"; filename: string; business: BusinessContext }): Promise<PhotoTags>;
  improveBrief(input: { prompt: string; business: BusinessContext; assets: AssetSummary[]; clarifyingAnswer?: string | null }): Promise<BriefResult>;
  draftStoryboard(input: { brief: Brief; business: BusinessContext; assets: AssetSummary[]; suggestedAssetIds?: string[]; feedback?: string[]; context?: IdeaContext | null }): Promise<StoryboardDraft>;
  reviseStoryboard(input: { brief: Brief; business: BusinessContext; assets: AssetSummary[]; current: StoryboardDraft; instruction: string; feedback?: string[]; context?: IdeaContext | null }): Promise<Revision>;
  route(input: { brief: Brief; scenes: RouterSceneInput[]; models: RegistryModel[]; feedback?: string[] }): Promise<RouterOutput>;
  concepts(input: {
    count: number;
    business: BusinessContext;
    assets: AssetSummary[];
    history: HistoryForConcepts[];
    steer: { id: string; direction: string; end_date: string } | null;
    feedbackSummary: string;
    assetUsage: Record<string, number>;
    feedback?: string[];
    /** v4: only types whose prerequisites pass (AM4-16), calendar items inside their window (AM4-15). */
    allowedTypes: string[];
    calendar: CalendarForAi[];
    postDate: string;
    recentTypes: string[];
  }): Promise<ConceptDraft[]>;
  caption(input: { brief: Brief; business: BusinessContext; scenes: Pick<SceneDraft, "voiceover" | "on_screen_text">[]; feedback?: string[]; prefs: CaptionPrefs; instruction?: string | null; context?: IdeaContext | null }): Promise<Caption>;
  /** AM4-8: one vision call per video. */
  visualQa(input: { scenes: QaSceneInput[] }): Promise<VisualQa>;
  /** Advanced editor "Ask Rample": the owner's request as the smallest set of changes. */
  planEdit(input: { business: BusinessContext; assets: AssetSummary[]; video: EditableVideo; instruction: string }): Promise<EditPlan>;
  /** AM4-17: a low-effort call that sees only the top two candidates and the brand tone. */
  tieBreak(input: { a: { goal: string; hook: string; rationale: string }; b: { goal: string; hook: string; rationale: string }; tone: string }): Promise<TieBreak>;
}

export class AiError extends Error {}

let client: Anthropic | null = null;
function anthropic(): Anthropic {
  client ??= new Anthropic();
  return client;
}

async function structured<S extends z.ZodType>(
  purpose: string,
  schema: S,
  system: string,
  content: Anthropic.Beta.Messages.BetaContentBlockParam[] | string,
  effort: "low" | "medium" | "high" = "medium",
  maxTokens = 16000,
): Promise<z.infer<S>> {
  const res = await anthropic().beta.messages.parse({
    model: config.claudeModel,
    max_tokens: maxTokens,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    thinking: { type: "adaptive" },
    output_config: { effort, format: betaZodOutputFormat(schema) },
    system,
    messages: [{ role: "user", content }],
  });
  await recordClaudeUsage(res, purpose); // billed even when the answer is rejected below
  if (res.stop_reason === "refusal") throw new AiError("Rample declined this request.");
  if (res.stop_reason === "max_tokens") throw new AiError("Rample's answer was cut off.");
  if (!res.parsed_output) throw new AiError("Rample returned output that did not match the schema.");
  return res.parsed_output as z.infer<S>;
}

const feedbackBlock = (fb?: string[]) =>
  fb && fb.length ? `\n\nYour previous answer was rejected by validation. Fix every problem:\n- ${fb.join("\n- ")}` : "";

const liveAi: Ai = {
  async tagPhoto({ imageBase64, mediaType, filename, business }) {
    return structured("tag_photo", PhotoTagsSchema, TAGGER_SYSTEM, [
      { type: "image", source: { type: "base64", media_type: mediaType, data: imageBase64 } },
      { type: "text", text: `Business type: ${business.business_type || "local small business"}. File name: ${filename}. Tag this photo.` },
    ], "low");
  },
  async improveBrief({ prompt, business, assets, clarifyingAnswer }) {
    return structured("brief",
      BriefResultSchema,
      BRIEF_SYSTEM,
      `${ownerData("business_profile", business)}\n${ownerData("owner_prompt", prompt)}\n${clarifyingAnswer ? ownerData("clarifying_answer", clarifyingAnswer) : ""}\n` +
        `Photo library areas available: ${[...new Set(assets.map((a) => a.area))].join(", ")}.\nWrite the brief.` +
        (clarifyingAnswer ? " The owner already answered your clarifying question, so set clarifying_question to null." : ""),
    );
  },
  async draftStoryboard({ brief, business, assets, suggestedAssetIds, feedback, context }) {
    const suggested = suggestedAssetIds?.length ? `\nThe concept suggests these photos, in order: ${suggestedAssetIds.join(", ")}. Use the first one as the hook's background.` : "";
    return structured("storyboard",
      StoryboardDraftSchema,
      STORYBOARD_SYSTEM,
      `${ownerData("business_profile", business)}\n${ownerData("brief", brief)}\n${ideaContext(context)}Eligible photos (use only these ids):\n${JSON.stringify(assets, null, 1)}${suggested}\nWrite the storyboard.${feedbackBlock(feedback)}`,
      "high",
    );
  },
  async reviseStoryboard({ brief, business, assets, current, instruction, feedback, context }) {
    return structured("revise",
      RevisionSchema,
      REVISE_SYSTEM,
      `${ownerData("business_profile", business)}\n${ownerData("brief", brief)}\n${ideaContext(context)}Eligible photos:\n${JSON.stringify(assets, null, 1)}\nCurrent storyboard:\n${JSON.stringify(current, null, 1)}\n${ownerData("requested_change", instruction)}\nReturn the full revised storyboard.${feedbackBlock(feedback)}`,
      "high",
    );
  },
  async planEdit({ business, assets, video, instruction }) {
    return structured("edit", EditPlanSchema, EDIT_SYSTEM,
      `${ownerData("business_profile", business)}\nEligible photos:\n${JSON.stringify(assets, null, 1)}\nThe current video:\n${JSON.stringify(video, null, 1)}\n${ownerData("requested_change", instruction)}\nReturn the smallest set of changes.`,
      "medium",
    );
  },
  async route({ brief, scenes, models, feedback }) {
    return structured("route",
      RouterOutputSchema,
      ROUTER_SYSTEM,
      `${ownerData("brief", brief)}\nAnimated scenes (with background photo tags and derived router tags):\n${JSON.stringify(scenes, null, 1)}\n\nRegistry (usable models only):\n${registryAsText(models)}\n\nReturn one decision per scene_order.${feedbackBlock(feedback)}`,
    );
  },
  async concepts({ count, business, assets, history, steer, feedbackSummary, assetUsage, feedback, allowedTypes, calendar, postDate, recentTypes }) {
    const out = await structured("concepts",
      ConceptListSchema,
      CONCEPT_SYSTEM,
      `${ownerData("business_profile", business)}\n${steer ? ownerData("active_steer", steer) : "No active steer."}\n` +
        `Planned post date: ${postDate}.\n` +
        `Calendar items inside their window (cite as calendar:<id>; closures and notes steer content only):\n${calendar.length ? ownerData("calendar", calendar) : "none"}\n` +
        `Concept types you may use (their prerequisites are met): ${allowedTypes.join(", ")}.\nTypes of the most recent automatic videos, newest first (prefer others): ${recentTypes.join(", ") || "none"}.\n` +
        `Eligible photos:\n${JSON.stringify(assets, null, 1)}\nPhoto usage counts (prefer low): ${JSON.stringify(assetUsage)}\n` +
        `Recent concept history: ${JSON.stringify(history)}\nOwner feedback so far: ${feedbackSummary || "none"}\n` +
        `Return exactly ${count} candidate concept(s)${count > 1 ? ", each of a different concept_type where the allowed types permit" : ""}.${feedbackBlock(feedback)}`,
    );
    return out.concepts;
  },
  async caption({ brief, business, scenes, feedback, prefs, instruction, context }) {
    return structured("caption",
      CaptionSchema,
      CAPTION_SYSTEM,
      `${ownerData("business_profile", business)}\n${ownerData("brief", brief)}\n${ideaContext(context)}${ownerData("caption_preferences", { length_characters: { short: 125, medium: 300, long: 600 }[prefs.length], emoji: prefs.emoji, tone: prefs.tone || business.tone || "friendly", never_use: prefs.banned })}\n` +
        `${instruction ? ownerData("caption_request", instruction) : ""}\nVideo lines: ${JSON.stringify(scenes)}\nWrite the caption. Do not add a signature line or fixed hashtags; code adds them.${feedbackBlock(feedback)}`,
      "low",
    );
  },
  async visualQa({ scenes }) {
    const content: Anthropic.Beta.Messages.BetaContentBlockParam[] = [];
    for (const s of scenes) {
      content.push({ type: "text", text: `Scene ${s.scene_order} (${s.subject || "scene"}). Source photo:` });
      content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: s.sourceJpegBase64 } });
      content.push({ type: "text", text: `Scene ${s.scene_order}: frames at 15%, 50% and 85% of the AI clip:` });
      for (const f of s.framesJpegBase64) content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: f } });
    }
    content.push({ type: "text", text: "Score every scene." });
    return structured("visual_qa", VisualQaSchema, QA_SYSTEM, content, "medium");
  },
  async tieBreak({ a, b, tone }) {
    return structured("concept_pick", TieBreakSchema, TIEBREAK_SYSTEM, `Brand tone: ${tone || "friendly"}\n${ownerData("candidate_a", a)}\n${ownerData("candidate_b", b)}\nPick one.`, "low", 2000);
  },
};

function ideaContext(c: IdeaContext | null | undefined): string {
  if (!c || (!c.rationale && !c.calendar_name)) return "";
  return `${ownerData("why_this_idea", { rationale: c.rationale, calendar_item: c.calendar_name })}\n`;
}

export function getAi(): Ai {
  return config.aiMode === "live" ? liveAi : mockAi;
}
