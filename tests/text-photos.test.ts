// Photos with text (signs, logos, menus): only Kling or Seedance animate them, and their scenes stay 5s or less.
import { describe, expect, it } from "vitest";
import { rankModels, validatePick, type RegistryModel } from "@/lib/core/router-rules";
import { validateStoryboard } from "@/lib/core/storyboard-rules";
import { sceneRouterTags } from "@/lib/core/vocab";
import type { SceneDraft } from "@/lib/core/schemas";

const model = (model_id: string, avoid: string[] = []): RegistryModel => ({
  model_id, provider: "x", display_name: model_id, endpoint: "", status: "usable", status_reason: "", enabled: true, pros: "", cons: "",
  best_for: [], avoid_for: avoid, start_image_support: true, min_duration: 3, max_duration: 15, allowed_durations: [], aspect_ratios: ["9:16"],
  resolution: "1080p", quality_tier: 9, cost_per_second: 0.1, latency_s: 60, prompt_guidelines: "", request_config: {}, evaluated_on: null, evaluator: null, registry_version: 1,
});
const registry = [model("kling-4-0"), model("seedance-2-5"), model("wan-3-0-prime", ["visible text"]), model("gemini-omni-1-2-flash", ["visible text"])];

describe("text photos", () => {
  it("tags a photo with text and keeps Wan and Gemini Omni off it", () => {
    const tags = sceneRouterTags({ shotType: "wide", textVisible: true });
    expect(tags).toContain("visible text");
    expect(validatePick("wan-3-0-prime", { duration_s: 4, tags }, registry)).toMatchObject({ ok: false, error: expect.stringContaining("warps text") });
    expect(validatePick("gemini-omni-1-2-flash", { duration_s: 4, tags }, registry).ok).toBe(false);
    expect(validatePick("kling-4-0", { duration_s: 4, tags }, registry).ok).toBe(true);
    expect(rankModels({ scene_order: 1, duration_s: 4, shot_type: "wide", treatment: "animate", tags }, registry).map((m) => m.model_id).sort()).toEqual(["kling-4-0", "seedance-2-5"]);
    // Photos without text can use any model.
    expect(validatePick("wan-3-0-prime", { duration_s: 4, tags: sceneRouterTags({ shotType: "wide" }) }, registry).ok).toBe(true);
  });

  it("keeps a scene on a text photo to 5 seconds", () => {
    const scene = (id: string, d: number): SceneDraft => ({ role: "showcase", duration_s: d, background_asset_id: id, on_screen_text: "", voiceover: "Come see us.", motion_prompt: "Slow push in. Keep the background exactly as in the source photo.", subject_description: "", shot_type: "wide", treatment: "animate" } as unknown as SceneDraft);
    const hook = { ...scene("plain", 3), role: "hook" } as SceneDraft;
    const assets = [{ id: "sign", eligible: true, text_visible: true }, { id: "plain", eligible: true, text_visible: false }];
    const errs = (d: number, id: string) => validateStoryboard([hook, scene(id, d)], { assets }).errors.filter((e) => e.includes("shows text"));
    expect(errs(6, "sign")).toHaveLength(1);
    expect(errs(5, "sign")).toHaveLength(0);
    expect(errs(7, "plain")).toHaveLength(0);
  });
});
