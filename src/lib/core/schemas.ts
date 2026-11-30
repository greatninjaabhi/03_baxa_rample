import { z } from "zod";
import {
  ANGLES,
  AREAS,
  CONCEPT_TYPES,
  MOTION_TAGS,
  PLATFORMS,
  QUALITY_ISSUES,
  SCENE_ROLES,
  SHOT_TYPES,
  TREATMENTS,
} from "./vocab";

// Schemas Claude's structured output must match. Every field is required
// (nullable where optional) so they map cleanly onto JSON-schema output
// formats. Numeric and length limits are enforced separately in code
// (storyboard-rules.ts), so a violation produces a clear, retryable error.

export const PhotoTagsSchema = z.object({
  area: z.enum(AREAS),
  angle: z.enum(ANGLES),
  subject: z.string(),
  people_visible: z.boolean(),
  faces_visible: z.boolean(),
  text_visible: z.boolean(),
  quality_issues: z.array(z.enum(QUALITY_ISSUES)),
  animation_suitability: z.enum(["high", "medium", "low", "unsuitable"]),
  motion_tags: z.array(z.enum(MOTION_TAGS)),
});
export type PhotoTags = z.infer<typeof PhotoTagsSchema>;

export const BriefSchema = z.object({
  goal: z.string(),
  offer: z.string().nullable(),
  audience: z.string(),
  tone: z.string(),
  platform: z.enum(PLATFORMS),
  target_length_s: z.number(),
  hook_idea: z.string(),
  must_include_facts: z.array(z.string()),
  call_to_action: z.string(),
});
export type Brief = z.infer<typeof BriefSchema>;

export const BriefResultSchema = z.object({
  brief: BriefSchema,
  clarifying_question: z.string().nullable(),
});
export type BriefResult = z.infer<typeof BriefResultSchema>;

export const SceneDraftSchema = z.object({
  role: z.enum(SCENE_ROLES),
  duration_s: z.number(),
  background_asset_id: z.string(),
  treatment: z.enum(TREATMENTS),
  shot_type: z.enum(SHOT_TYPES),
  motion_prompt: z.string(),
  subject_description: z.string().nullable(),
  voiceover: z.string(),
  on_screen_text: z.string(),
});
export type SceneDraft = z.infer<typeof SceneDraftSchema>;

export const StoryboardDraftSchema = z.object({
  title: z.string(),
  music_mood: z.string(),
  rationale: z.string(),
  scenes: z.array(SceneDraftSchema),
});
export type StoryboardDraft = z.infer<typeof StoryboardDraftSchema>;

export const RevisionSchema = StoryboardDraftSchema.extend({ change_note: z.string() });
export type Revision = z.infer<typeof RevisionSchema>;

export const RouterPickSchema = z.object({
  scene_order: z.number().int(),
  model_id: z.string().nullable(),
  reason: z.string(),
  fallback: z.array(z.string()),
  confidence: z.enum(["high", "medium", "low"]),
  model_prompt: z.string(),
});
export type RouterPick = z.infer<typeof RouterPickSchema>;

export const RouterOutputSchema = z.object({ decisions: z.array(RouterPickSchema) });
export type RouterOutput = z.infer<typeof RouterOutputSchema>;

export const ConceptDraftSchema = z.object({
  concept_type: z.enum(CONCEPT_TYPES),
  goal: z.string(),
  hook_idea: z.string(),
  rationale: z.string(),
  facts_used: z.array(z.string()),
  suggested_asset_ids: z.array(z.string()),
  platform: z.enum(PLATFORMS),
  target_length_s: z.number(),
  tone: z.string(),
});
export type ConceptDraft = z.infer<typeof ConceptDraftSchema>;

export const ConceptListSchema = z.object({ concepts: z.array(ConceptDraftSchema) });

/** Full concept record (Section 6.2 output table). */
export interface Concept extends ConceptDraft {
  concept_id: string;
  source: "auto" | "suggest";
  steer_id: string | null;
  external_signals: unknown[];
}

export const CaptionSchema = z.object({ caption: z.string(), hashtags: z.array(z.string()) });
export type Caption = z.infer<typeof CaptionSchema>;
