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
  type Brief,
  type BriefResult,
  type Caption,
  type ConceptDraft,
  type PhotoTags,
  type Revision,
  type RouterOutput,
  type SceneDraft,
  type StoryboardDraft,
} from "../../core/schemas";
import { registryAsText, type RegistryModel } from "../../core/router-rules";
import { config } from "../config";
import { BRIEF_SYSTEM, CAPTION_SYSTEM, CONCEPT_SYSTEM, ownerData, REVISE_SYSTEM, ROUTER_SYSTEM, STORYBOARD_SYSTEM, TAGGER_SYSTEM } from "./prompts";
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

export interface Ai {
  tagPhoto(input: { imageBase64: string; mediaType: "image/jpeg" | "image/png"; filename: string; business: BusinessContext }): Promise<PhotoTags>;
  improveBrief(input: { prompt: string; business: BusinessContext; assets: AssetSummary[]; clarifyingAnswer?: string | null }): Promise<BriefResult>;
  draftStoryboard(input: { brief: Brief; business: BusinessContext; assets: AssetSummary[]; suggestedAssetIds?: string[]; feedback?: string[] }): Promise<StoryboardDraft>;
  reviseStoryboard(input: { brief: Brief; business: BusinessContext; assets: AssetSummary[]; current: StoryboardDraft; instruction: string; feedback?: string[] }): Promise<Revision>;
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
  }): Promise<ConceptDraft[]>;
  caption(input: { brief: Brief; business: BusinessContext; scenes: Pick<SceneDraft, "voiceover" | "on_screen_text">[]; feedback?: string[] }): Promise<Caption>;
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
): Promise<z.infer<S>> {
  const res = await anthropic().beta.messages.parse({
    model: config.claudeModel,
    max_tokens: 16000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    thinking: { type: "adaptive" },
    output_config: { effort, format: betaZodOutputFormat(schema) },
    system,
    messages: [{ role: "user", content }],
  });
  await recordClaudeUsage(res, purpose); // billed even when the answer is rejected below
  if (res.stop_reason === "refusal") throw new AiError("Claude declined this request.");
  if (res.stop_reason === "max_tokens") throw new AiError("Claude's answer was cut off.");
  if (!res.parsed_output) throw new AiError("Claude returned output that did not match the schema.");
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
  async draftStoryboard({ brief, business, assets, suggestedAssetIds, feedback }) {
    const suggested = suggestedAssetIds?.length ? `\nThe concept suggests these photos, in order: ${suggestedAssetIds.join(", ")}. Use the first one as the hook's background.` : "";
    return structured("storyboard",
      StoryboardDraftSchema,
      STORYBOARD_SYSTEM,
      `${ownerData("business_profile", business)}\n${ownerData("brief", brief)}\nEligible photos (use only these ids):\n${JSON.stringify(assets, null, 1)}${suggested}\nWrite the storyboard.${feedbackBlock(feedback)}`,
      "high",
    );
  },
  async reviseStoryboard({ brief, business, assets, current, instruction, feedback }) {
    return structured("revise",
      RevisionSchema,
      REVISE_SYSTEM,
      `${ownerData("business_profile", business)}\n${ownerData("brief", brief)}\nEligible photos:\n${JSON.stringify(assets, null, 1)}\nCurrent storyboard:\n${JSON.stringify(current, null, 1)}\n${ownerData("requested_change", instruction)}\nReturn the full revised storyboard.${feedbackBlock(feedback)}`,
      "high",
    );
  },
  async route({ brief, scenes, models, feedback }) {
    return structured("route",
      RouterOutputSchema,
      ROUTER_SYSTEM,
      `${ownerData("brief", brief)}\nAnimated scenes (with background photo tags and derived router tags):\n${JSON.stringify(scenes, null, 1)}\n\nRegistry (usable models only):\n${registryAsText(models)}\n\nReturn one decision per scene_order.${feedbackBlock(feedback)}`,
    );
  },
  async concepts({ count, business, assets, history, steer, feedbackSummary, assetUsage, feedback }) {
    const out = await structured("concepts",
      ConceptListSchema,
      CONCEPT_SYSTEM,
      `${ownerData("business_profile", business)}\n${steer ? ownerData("active_steer", steer) : "No active steer."}\n` +
        `Eligible photos:\n${JSON.stringify(assets, null, 1)}\nPhoto usage counts (prefer low): ${JSON.stringify(assetUsage)}\n` +
        `Recent concept history (last 14 days): ${JSON.stringify(history)}\nOwner feedback so far: ${feedbackSummary || "none"}\nexternal_signals: []\n` +
        `Return exactly ${count} concept(s)${count > 1 ? ", each of a different concept_type where the profile allows" : ""}.${feedbackBlock(feedback)}`,
    );
    return out.concepts;
  },
  async caption({ brief, business, scenes, feedback }) {
    return structured("caption",
      CaptionSchema,
      CAPTION_SYSTEM,
      `${ownerData("business_profile", business)}\n${ownerData("brief", brief)}\nVideo lines: ${JSON.stringify(scenes)}\nWrite the caption.${feedbackBlock(feedback)}`,
      "low",
    );
  },
};

export function getAi(): Ai {
  return config.aiMode === "live" ? liveAi : mockAi;
}
