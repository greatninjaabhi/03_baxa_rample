// Storyboard hard limits and warnings (PRD Sections 6.4 and 6.5, FR-6, FR-7, FR-33).
import { extractFacts } from "./facts";
import type { Brief, SceneDraft } from "./schemas";
import { LIMITS } from "./vocab";

export interface AssetEligibility {
  id: string;
  eligible: boolean;
  reason?: string;
  /** The photo shows text (a sign, logo or menu). */
  text_visible?: boolean;
}

export interface StoryboardCheck {
  errors: string[];
  warnings: string[];
}

const KEEP_BACKGROUND = "Keep the background exactly as in the source photo.";

export function maxVoiceoverWords(durationS: number): number {
  return Math.ceil(durationS * LIMITS.voiceoverWordsPerSecond);
}

export function countWords(text: string): number {
  return text.trim() ? text.trim().split(/\s+/).length : 0;
}

export function runtimeOf(scenes: Pick<SceneDraft, "duration_s">[]): number {
  return Math.round(scenes.reduce((s, x) => s + Number(x.duration_s), 0) * 100) / 100;
}

/**
 * Deterministic fixes applied before validation: every scene is an AI-animated
 * clip (any other treatment becomes "animate"), and every motion prompt tells
 * the model to keep the background as in the source photo (Section 6.5).
 */
export function normalizeScenes<T extends SceneDraft>(scenes: T[]): T[] {
  return scenes.map((s) => {
    const out = { ...s, on_screen_text: s.on_screen_text.trim(), voiceover: s.voiceover.trim() };
    if (out.treatment !== "end_card") out.treatment = "animate";
    if (out.motion_prompt.trim() && !/background/i.test(out.motion_prompt)) {
      out.motion_prompt = `${out.motion_prompt.trim()} ${KEEP_BACKGROUND}`.trim();
    }
    return out;
  });
}

const TEXT_RENDER_REQUEST = /\b(show|render|display|write|add|spell|print|animate)\b[^.]{0,30}\b(text|logo|price|words|letters|caption|title|sign reading)\b/i;

export function validateStoryboard(
  scenes: SceneDraft[],
  ctx: { assets: AssetEligibility[]; brief?: Pick<Brief, "offer"> | null; voiceMode?: "continuous" | "per_scene" },
): StoryboardCheck {
  const errors: string[] = [];
  const warnings: string[] = [];
  const assetMap = new Map(ctx.assets.map((a) => [a.id, a]));

  if (scenes.length === 0) {
    return { errors: ["The storyboard has no scenes."], warnings };
  }

  // Hook rule.
  const hook = scenes[0];
  if (hook.role !== "hook") errors.push("Scene 1 must be the hook.");
  if (Number(hook.duration_s) > LIMITS.hookMax) errors.push(`The hook lasts ${hook.duration_s}s; it must be ${LIMITS.hookMax}s or less.`);
  if (hook.treatment === "end_card") errors.push("The hook cannot be an end card (never a logo or slow intro).");
  scenes.slice(1).forEach((s, i) => {
    if (s.role === "hook") errors.push(`Scene ${i + 2} is a second hook; only scene 1 is the hook.`);
  });

  // Hook leads with the offer when the brief has one (FR-7).
  const offer = ctx.brief?.offer?.trim();
  if (offer) {
    const offerFacts = extractFacts(offer).filter((f) => f.kind === "price" || f.kind === "percent");
    const hookFacts = extractFacts(`${hook.on_screen_text} ${hook.voiceover}`);
    if (offerFacts.length > 0) {
      const hit = offerFacts.some((o) => hookFacts.some((h) => h.kind === o.kind && h.value === o.value));
      if (!hit) errors.push(`The hook must lead with the offer (${offerFacts.map((f) => f.raw).join(", ")}) in its text or voiceover.`);
    } else if (!hook.on_screen_text && !hook.voiceover) {
      errors.push("The hook must lead with the offer in its text or voiceover.");
    }
  }

  // Per-scene limits.
  let endCards = 0;
  scenes.forEach((s, i) => {
    const n = i + 1;
    const d = Number(s.duration_s);
    if (!(d >= LIMITS.sceneMin && d <= LIMITS.sceneMax)) errors.push(`Scene ${n} lasts ${s.duration_s}s; each scene must be ${LIMITS.sceneMin} to ${LIMITS.sceneMax}s.`);
    else if (d > LIMITS.textSceneMax && assetMap.get(s.background_asset_id)?.text_visible)
      errors.push(`Scene ${n} lasts ${s.duration_s}s, but its photo shows text (a sign, logo or menu); keep it ${LIMITS.textSceneMax}s or less so the text stays sharp.`);
    if (s.on_screen_text.length > LIMITS.overlayMaxChars) errors.push(`Scene ${n} overlay text is ${s.on_screen_text.length} characters; the limit is ${LIMITS.overlayMaxChars}.`);
    const words = countWords(s.voiceover);
    const maxWords = maxVoiceoverWords(d);
    // A continuous voiceover flows across cuts, so only the whole script has to fit (checked below).
    if (ctx.voiceMode !== "continuous" && words > maxWords) errors.push(`Scene ${n} voiceover has ${words} words; at about ${LIMITS.voiceoverWordsPerSecond} words per second a ${d}s scene fits ${maxWords}.`);
    const asset = assetMap.get(s.background_asset_id);
    if (!s.background_asset_id) errors.push(`Scene ${n} has no background photo.`);
    else if (!asset) errors.push(`Scene ${n} uses unknown photo ${s.background_asset_id}.`);
    else if (!asset.eligible) errors.push(`Scene ${n} uses photo ${s.background_asset_id}, which is not eligible (${asset.reason ?? "excluded"}).`);
    if (s.treatment === "end_card") {
      endCards += 1;
      if (i !== scenes.length - 1) errors.push(`Scene ${n} is an end card; the end card must be last.`);
    }
    // Every scene, the end card included, is animated by a video model.
    if (!s.motion_prompt.trim()) errors.push(`Scene ${n} has no motion prompt; every scene is an AI-animated clip.`);
    if (TEXT_RENDER_REQUEST.test(s.motion_prompt) || extractFacts(s.motion_prompt).length > 0)
      errors.push(`Scene ${n} motion prompt asks the video model for text, prices, or logos; those are added in assembly only.`);
  });
  if (ctx.voiceMode === "continuous") {
    const words = scenes.reduce((n, s) => n + countWords(s.voiceover), 0);
    const room = Math.max(0, runtimeOf(scenes) - 0.5);
    const fits = maxVoiceoverWords(room);
    if (words > fits) errors.push(`The voiceover has ${words} words; at about ${LIMITS.voiceoverWordsPerSecond} words per second a ${runtimeOf(scenes)}s video fits ${fits}.`);
  }
  if (endCards > 1) errors.push(`The storyboard has ${endCards} end cards; at most one is allowed.`);

  const runtime = runtimeOf(scenes);
  if (runtime < LIMITS.runtimeMin || runtime > LIMITS.runtimeMax)
    errors.push(`Total runtime is ${runtime}s; it must be ${LIMITS.runtimeMin} to ${LIMITS.runtimeMax}s.`);
  else if (runtime < LIMITS.runtimeTargetMin || runtime > LIMITS.runtimeTargetMax)
    warnings.push(`Total runtime is ${runtime}s; the target is ${LIMITS.runtimeTargetMin} to ${LIMITS.runtimeTargetMax}s.`);
  if (scenes.length < LIMITS.scenesTargetMin || scenes.length > LIMITS.scenesTargetMax)
    warnings.push(`The storyboard has ${scenes.length} scenes; the target is ${LIMITS.scenesTargetMin} to ${LIMITS.scenesTargetMax}.`);

  return { errors, warnings };
}
