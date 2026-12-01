// Background preparation for the Create page: writes the brief and, for
// "Create & post automatically", drafts and approves the storyboard. It runs
// after the response (next/server after()), because Next.js runs one server
// action at a time and a minute-long action would block every tab click.
import { audit } from "../audit";
import { q } from "../db";
import * as sb from "./storyboard";

export type PrepareOutcome = "brief_ready" | "approved" | "failed" | "gone";

/**
 * Idempotent: skips the brief or the storyboard when they already exist, so
 * "Try again" resumes where it stopped. A failure is stored in failure_reason
 * (nothing has been rendered yet) and shown on the project page.
 */
export async function prepareProject(projectId: string, businessId: string, actor: string, describeError: (e: unknown) => string = (e) => (e instanceof Error ? e.message : String(e))): Promise<PrepareOutcome> {
  const claimed = await q<{ autopilot: boolean }>("UPDATE projects SET failure_reason = NULL, updated_at = now() WHERE id = $1 AND business_id = $2 AND deleted_at IS NULL RETURNING autopilot", [projectId, businessId]);
  if (!claimed.length) return "gone";
  try {
    if (!(await sb.getProject(projectId)).improved_brief) await sb.improveBrief(projectId);
    if (!claimed[0].autopilot) return "brief_ready";
    const latest = await q<{ version: number; state: string }>("SELECT version, state FROM storyboard_versions WHERE project_id = $1 ORDER BY version DESC LIMIT 1", [projectId]);
    const v = latest[0] ?? (await sb.generateStoryboard(projectId, actor));
    if (["draft", "revised"].includes(v.state)) await sb.approveVersion(projectId, businessId, v.version, actor);
    return "approved";
  } catch (e) {
    const p = await sb.getProject(projectId).catch(() => null);
    if (!p) return "gone";
    const what = !p.improved_brief ? "Rample could not write the brief" : "Rample could not finish this one automatically";
    await q("UPDATE projects SET failure_reason = $2, updated_at = now() WHERE id = $1", [projectId, `${what}. Nothing was rendered. ${describeError(e)}`.slice(0, 900)]);
    await audit(actor, "project.prepare_failed", "project", projectId, { error: describeError(e).slice(0, 300) });
    return "failed";
  }
}
