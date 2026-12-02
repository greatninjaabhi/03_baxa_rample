// Model registry rules and the deterministic parts of routing (PRD Section 5).

export interface RegistryModel {
  model_id: string;
  provider: string;
  display_name: string;
  endpoint: string;
  status: "usable" | "usable_with_caveats" | "not_usable";
  status_reason: string;
  enabled: boolean;
  pros: string;
  cons: string;
  best_for: string[];
  avoid_for: string[];
  start_image_support: boolean;
  min_duration: number;
  max_duration: number;
  allowed_durations: number[];
  aspect_ratios: string[];
  resolution: string;
  quality_tier: number;
  cost_per_second: number;
  latency_s: number;
  prompt_guidelines: string;
  request_config: Record<string, unknown>;
  evaluated_on: string | null;
  evaluator: string | null;
  registry_version: number;
}

export interface RoutableScene {
  scene_order: number;
  duration_s: number;
  shot_type: string;
  treatment: string;
  tags: string[];
}

export const TARGET_ASPECT = "9:16";

/** Models Claude may route to: enabled and not marked not usable. */
export function usableModels(models: RegistryModel[]): RegistryModel[] {
  return models.filter((m) => m.enabled && m.status !== "not_usable");
}

/** The clip length we request from the model: the shortest allowed duration that covers the scene. */
export function billedDuration(model: RegistryModel, sceneDuration: number): number | null {
  const allowed = [...model.allowed_durations].map(Number).sort((a, b) => a - b);
  if (allowed.length > 0) return allowed.find((d) => d >= sceneDuration) ?? null;
  const d = Math.max(Number(model.min_duration), Math.ceil(sceneDuration));
  return d <= Number(model.max_duration) ? d : null;
}

export function sceneCredits(model: RegistryModel, sceneDuration: number): number {
  const d = billedDuration(model, sceneDuration);
  return d === null ? 0 : Math.round(d * Number(model.cost_per_second) * 10000) / 10000;
}

/**
 * Photos with text (signs, logos, menus) go only to models that keep text readable. A model that
 * lists "visible text" in avoid_for (Wan, Gemini Omni) is never used for them, not even as a fallback.
 */
export const TEXT_TAG = "visible text";

/** Hard constraints first: start image, aspect ratio, duration (Section 5.3), and no text-warping model on a text photo. */
export function hardConstraintErrors(model: RegistryModel, scene: Pick<RoutableScene, "duration_s"> & { tags?: string[] }): string[] {
  const errors: string[] = [];
  if (scene.tags?.includes(TEXT_TAG) && model.avoid_for.includes(TEXT_TAG)) errors.push("warps text, and this scene's photo shows text");
  if (!model.start_image_support) errors.push("does not animate from a supplied photo");
  if (!model.aspect_ratios.includes(TARGET_ASPECT)) errors.push(`does not support ${TARGET_ASPECT}`);
  if (billedDuration(model, Number(scene.duration_s)) === null) errors.push(`cannot cover a ${scene.duration_s}s scene`);
  return errors;
}

/** Server-side validation of a router pick (Section 5.1 step 4, FR-13). */
export function validatePick(modelId: string | null, scene: Pick<RoutableScene, "duration_s"> & { tags?: string[] }, models: RegistryModel[]): { ok: boolean; error?: string } {
  if (!modelId) return { ok: false, error: "no model picked" };
  const m = models.find((x) => x.model_id === modelId);
  if (!m) return { ok: false, error: `model ${modelId} is not in the registry` };
  if (!m.enabled) return { ok: false, error: `model ${modelId} is disabled` };
  if (m.status === "not_usable") return { ok: false, error: `model ${modelId} is marked not usable` };
  const hard = hardConstraintErrors(m, scene);
  if (hard.length) return { ok: false, error: `model ${modelId} ${hard.join(", ")}` };
  return { ok: true };
}

const RES_RANK: Record<string, number> = { "480p": 0, "720p": 1, "1080p": 2, "1440p": 3, "4k": 4, "2160p": 4 };

export function fitScore(model: RegistryModel, sceneTags: string[]): number {
  const best = sceneTags.filter((t) => model.best_for.includes(t)).length;
  const avoid = sceneTags.filter((t) => model.avoid_for.includes(t)).length;
  return best * 2 - avoid * 3;
}

/**
 * Rank candidates for a scene: hard constraints, then fit against best_for and
 * avoid_for, then quality (resolution, then model tier). Cost and speed are
 * not routing criteria.
 */
export function rankModels(scene: RoutableScene, models: RegistryModel[]): RegistryModel[] {
  return usableModels(models)
    .filter((m) => hardConstraintErrors(m, scene).length === 0)
    .sort((a, b) => {
      const fit = fitScore(b, scene.tags) - fitScore(a, scene.tags);
      if (fit !== 0) return fit;
      const res = (RES_RANK[b.resolution.toLowerCase()] ?? 1) - (RES_RANK[a.resolution.toLowerCase()] ?? 1);
      if (res !== 0) return res;
      if (b.quality_tier !== a.quality_tier) return b.quality_tier - a.quality_tier;
      if (a.status !== b.status) return a.status === "usable" ? -1 : 1;
      return a.model_id.localeCompare(b.model_id);
    });
}

export function ruleConfidence(model: RegistryModel, sceneTags: string[]): "high" | "medium" | "low" {
  const avoid = sceneTags.some((t) => model.avoid_for.includes(t));
  const best = sceneTags.filter((t) => model.best_for.includes(t)).length;
  if (avoid) return "low";
  if (best >= 2) return "high";
  if (best === 1) return "medium";
  return "low";
}

export function isStale(model: Pick<RegistryModel, "evaluated_on">, today: string, windowDays: number): boolean {
  if (!model.evaluated_on) return true;
  const age = (Date.parse(today) - Date.parse(model.evaluated_on)) / 86_400_000;
  return age > windowDays;
}

export interface TestSceneScore {
  scene: number;
  fidelity: number;
  realism: number;
  motion: number;
  artifacts: number;
  failures?: string;
}

/** Appendix A.3 proposed "usable" rule: accepts a start image and averages 4+ on fidelity across the test set. */
export function usableByRule(startImage: boolean, scores: TestSceneScore[]): boolean {
  if (!startImage || scores.length === 0) return false;
  const avg = scores.reduce((s, x) => s + x.fidelity, 0) / scores.length;
  return avg >= 4;
}

/** Plain-text registry summary handed to Claude (Section 5.4: data, not tools). */
export function registryAsText(models: RegistryModel[]): string {
  return usableModels(models)
    .map(
      (m) =>
        `- model_id: ${m.model_id} | ${m.display_name} | status: ${m.status} | resolution: ${m.resolution} | tier: ${m.quality_tier}` +
        ` | start image: ${m.start_image_support ? "yes" : "no"} | durations: ${m.allowed_durations.join("/") || `${m.min_duration}-${m.max_duration}`}s` +
        ` | aspect: ${m.aspect_ratios.join(",")}\n  best_for: ${m.best_for.join(", ") || "none"}\n  avoid_for: ${m.avoid_for.join(", ") || "none"}` +
        `\n  pros: ${m.pros}\n  cons: ${m.cons}\n  prompt_guidelines: ${m.prompt_guidelines}`,
    )
    .join("\n");
}
