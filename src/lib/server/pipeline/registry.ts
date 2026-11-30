// Model registry ops (PRD Section 5; FR-11, FR-15, FR-17, FR-34). Changes apply without a redeploy.
import { usableByRule, type TestSceneScore } from "../../core/router-rules";
import { ROUTER_TAGS } from "../../core/vocab";
import { audit } from "../audit";
import { json, maybe, tx, UserError } from "../db";

async function bump(t: { query: (s: string, p?: unknown[]) => Promise<unknown[]> }, modelId: string | null) {
  const rows = (await t.query("UPDATE registry_meta SET global_version = global_version + 1 WHERE id = 1 RETURNING global_version")) as { global_version: number }[];
  if (modelId) await t.query("UPDATE model_registry SET registry_version = $2, updated_at = now() WHERE model_id = $1", [modelId, rows[0].global_version]);
}

export async function setEnabled(modelId: string, enabled: boolean, actor: string) {
  await tx(async (t) => {
    await t.query("UPDATE model_registry SET enabled = $2 WHERE model_id = $1", [modelId, enabled]);
    await bump(t, modelId);
  });
  await audit(actor, enabled ? "registry.enabled" : "registry.disabled", "model", modelId);
}

export async function setPin(shotType: string, modelId: string | null, fallbackId: string | null, actor: string) {
  await tx(async (t) => {
    if (!modelId) await t.query("DELETE FROM model_pins WHERE shot_type = $1", [shotType]);
    else
      await t.query(
        "INSERT INTO model_pins (shot_type, model_id, fallback_model_id, created_by) VALUES ($1,$2,$3,$4) ON CONFLICT (shot_type) DO UPDATE SET model_id = $2, fallback_model_id = $3, created_by = $4, created_at = now()",
        [shotType, modelId, fallbackId || null, actor],
      );
    await bump(t, null);
  });
  await audit(actor, "registry.pin", "model_pin", shotType, { modelId, fallbackId });
}

export interface Evaluation {
  status: "usable" | "usable_with_caveats" | "not_usable";
  status_reason: string;
  pros: string;
  cons: string;
  best_for: string[];
  avoid_for: string[];
  prompt_guidelines: string;
  evidence_links: string[];
  evaluator: string;
  evaluated_on: string;
  test_scores: TestSceneScore[];
  observations: { text: string; tags: string[]; kind: "pro" | "con" }[];
}

/** Loads a UI/UX evaluation (Appendix A). The usable rule is checked and reported. */
export async function saveEvaluation(modelId: string, e: Evaluation, actor: string): Promise<{ ruleSaysUsable: boolean }> {
  const m = await maybe<{ start_image_support: boolean }>("SELECT start_image_support FROM model_registry WHERE model_id = $1", [modelId]);
  if (!m) throw new UserError("Unknown model.");
  const vocab = new Set<string>(ROUTER_TAGS);
  const extra = [...e.best_for, ...e.avoid_for].filter((t) => !vocab.has(t));
  const ruleSaysUsable = usableByRule(m.start_image_support, e.test_scores);
  await tx(async (t) => {
    await t.query(
      `UPDATE model_registry SET status=$2, status_reason=$3, pros=$4, cons=$5, best_for=$6, avoid_for=$7, prompt_guidelines=$8, evidence_links=$9,
         evaluator=$10, evaluated_on=$11, test_scores=$12, observations=$13 WHERE model_id=$1`,
      [modelId, e.status, e.status_reason, e.pros, e.cons, json(e.best_for), json(e.avoid_for), e.prompt_guidelines, json(e.evidence_links), e.evaluator, e.evaluated_on, json(e.test_scores), json(e.observations)],
    );
    await bump(t, modelId);
  });
  await audit(actor, "registry.evaluated", "model", modelId, { status: e.status, ruleSaysUsable, newTags: extra });
  return { ruleSaysUsable };
}
