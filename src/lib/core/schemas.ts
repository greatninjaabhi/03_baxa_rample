import { z } from "zod";
import {
  ANGLES,
  AREAS,
  CONCEPT_TYPES,
  DETAIL_KINDS,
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
export type BriefCore = z.infer<typeof BriefSchema>;

/** The stored brief: Claude's fields plus, for ideas, the typed facts built in code (AM4-14). */
export interface Brief extends BriefCore {
  typed_facts?: { ref: string; kind: string; text: string }[];
}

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
  /** AM4-11: which business detail the overlay states (verified and corrected in code). */
  detail_kind: z.enum(DETAIL_KINDS),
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

/** AM4-8: one Claude vision call per video scores every raw clip against its source photo. */
export const VisualQaSchema = z.object({
  scenes: z.array(
    z.object({
      scene_order: z.number().int(),
      fidelity: z.number().int(),
      issues: z.array(z.enum(["face_distortion", "hand_artifacts", "text_garble", "logo_changed", "background_changed", "watermark", "flicker_or_morph", "off_topic"])),
      notes: z.string(),
    }),
  ),
});
export type VisualQa = z.infer<typeof VisualQaSchema>;

/** AM4-17: the low-effort tie-break between the top two candidates. */
export const TieBreakSchema = z.object({ pick: z.enum(["a", "b"]), reason: z.string() });
export type TieBreak = z.infer<typeof TieBreakSchema>;

/**
 * "Ask Rample" in the advanced editor: a plain-language request turned into the
 * smallest set of changes. Only what changes is redone: text, style and voice
 * changes reuse every animated scene; a scene is re-animated only when the owner
 * asks for that scene to look or move differently.
 */
export const EditPlanSceneSchema = z.object({
  scene_order: z.number().int(),
  voiceover: z.string().nullable(),
  on_screen_text: z.string().nullable(),
  duration_s: z.number().nullable(),
  /** New description of what the scene shows and how it moves (re-animates the scene). */
  new_description: z.string().nullable(),
  /** A different photo for the scene, by id (re-animates the scene). */
  background_asset_id: z.string().nullable(),
  /** Re-animate the scene as it is, for a fresh take. */
  redo: z.boolean(),
});
export const EditPlanSchema = z.object({
  summary: z.string(),
  cannot_do: z.string().nullable(),
  voice_mode: z.enum(["continuous", "per_scene"]).nullable(),
  caption: z.string().nullable(),
  hashtags: z.array(z.string()).nullable(),
  text_style: z
    .object({
      text_mode: z.enum(["details_only", "captions"]).nullable(),
      preset: z.enum(["classic", "reels_safe", "bold", "minimal", "brand"]).nullable(),
      position: z.enum(["lower", "middle", "upper"]).nullable(),
      size: z.enum(["small", "medium", "large", "xl"]).nullable(),
      color: z.enum(["light_on_dark", "dark_on_light", "brand"]).nullable(),
      font: z.enum(["classic", "modern", "headline", "rounded", "elegant", "marker", "script", "typewriter"]).nullable().optional(),
      caption_position: z.enum(["top", "upper", "middle", "lower", "bottom"]).nullable().optional(),
      text_color: z.string().nullable().optional(),
      background: z.enum(["box", "highlight", "outline", "shadow", "none"]).nullable().optional(),
      bg_color: z.string().nullable().optional(),
      animation: z.enum(["none", "fade", "slide", "pop", "typewriter", "word_by_word", "karaoke", "one_word"]).nullable().optional(),
      highlight_color: z.string().nullable().optional(),
      uppercase: z.boolean().nullable().optional(),
    })
    .nullable(),
  /** Voice changes: which voice reads the video, its mood, and its pace. null leaves it as it is. */
  voice: z
    .object({
      /** One of the voice ids you are given. */
      voice_id: z.string().nullable(),
      style: z.enum(["natural", "friendly", "warm", "calm", "soothing", "professional", "energetic", "excited"]).nullable(),
      speed: z.enum(["slower", "normal", "faster"]).nullable(),
    })
    .nullable()
    .optional(),
  /** Music changes. Only what the owner asked about is set; null leaves it as it is. */
  music: z
    .object({
      /** auto: Rample picks for the mood; track: the track in track_id; none: no music. */
      mode: z.enum(["auto", "track", "none"]).nullable(),
      mood: z.enum(["upbeat", "chill", "warm", "cinematic", "energetic", "elegant", "playful"]).nullable(),
      track_id: z.string().nullable(),
      volume: z.enum(["quiet", "medium", "loud"]).nullable(),
      duck: z.boolean().nullable(),
      /** Compose a brand-new track for this video with AI. */
      new_track: z.boolean().nullable(),
    })
    .nullable()
    .optional(),
  scenes: z.array(EditPlanSceneSchema),
});
export type EditPlan = z.infer<typeof EditPlanSchema>;
