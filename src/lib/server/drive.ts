// Keeps one project's render moving right after approval, so it does not wait
// for the next scheduled tick (on Vercel Hobby, GitHub's "every 5 minutes"
// schedule can run hours apart). Each hop runs inside one serverless function
// via after(), ticks every few seconds, and before the function time limit
// hands off to a fresh function through /api/cron/drive. The chain stops as
// soon as the project has nothing left to render or assemble.
import { safeEqual } from "./crypto";
import { maybe, q } from "./db";
import { tick } from "./jobs";

/** Do not start a tick with less than this left: assembly must finish before the function is cut off. */
const SAFETY_MS = 150_000;
/** About an hour of driving at ~145 s per hop on a 300 s function; the scheduled tick covers anything longer. */
export const MAX_HOPS = 25;
export const FUNCTION_BUDGET_MS = 295_000;

/** On a long-running server the in-process loop already ticks every few seconds. */
export function driveNeeded(): boolean {
  return process.env.RUN_WORKER_IN_PROCESS === "false" || process.env.VERCEL === "1";
}

/** True while the project still has scenes to render or a video to assemble. */
export async function projectBusy(projectId: string): Promise<boolean> {
  const r = await q(
    `SELECT 1 FROM projects p WHERE p.id = $1 AND p.deleted_at IS NULL AND (
       EXISTS (SELECT 1 FROM storyboard_versions v WHERE v.project_id = p.id AND v.state IN ('approved','rendering'))
       OR EXISTS (SELECT 1 FROM render_jobs j WHERE j.project_id = p.id AND j.status IN ('queued','submitted'))
       OR EXISTS (SELECT 1 FROM final_videos f WHERE f.project_id = p.id AND f.assembly_status = 'running')
     )`,
    [projectId],
  );
  return r.length > 0;
}

const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms));
const tickEveryMs = () => Number(process.env.DRIVE_TICK_MS ?? 5_000);

/** Ticks until the project is done or this function is close to its time limit. Returns true if it is still busy. */
export async function driveProject(projectId: string, deadline: number): Promise<boolean> {
  while (Date.now() + SAFETY_MS < deadline) {
    const started = Date.now();
    await tick().catch((e) => console.error("[drive] tick failed", e));
    if (!(await projectBusy(projectId))) return false;
    const wait = tickEveryMs() - (Date.now() - started);
    if (wait > 0) await sleep(wait);
  }
  return projectBusy(projectId);
}

/** True while any business has scenes rendering, a video to check or assemble, or a post being processed. */
export async function workBusy(): Promise<boolean> {
  const r = await q(
    `SELECT 1 WHERE
       EXISTS (SELECT 1 FROM storyboard_versions v JOIN projects p ON p.id = v.project_id WHERE p.deleted_at IS NULL AND v.state IN ('approved','rendering'))
       OR EXISTS (SELECT 1 FROM render_jobs WHERE status IN ('queued','submitted'))
       OR EXISTS (SELECT 1 FROM final_videos WHERE assembly_status = 'running')
       OR EXISTS (SELECT 1 FROM publish_jobs WHERE status = 'publishing')`,
  );
  return r.length > 0;
}

/** How long one scheduler kick keeps ticking: just under the scheduler's one-minute interval. */
export const KICK_WINDOW_MS = 50_000;

/**
 * One scheduler kick (once a minute from the database, see db/supabase/scheduler.sql):
 * runs a tick, which starts any due automatic run, then keeps ticking every few
 * seconds while renders, checks, assembly or posts are in flight. An idle minute
 * costs a single tick.
 */
export async function kick(deadline: number): Promise<number> {
  let ticks = 0;
  for (;;) {
    const started = Date.now();
    await tick().catch((e) => console.error("[kick] tick failed", e));
    ticks++;
    if (Date.now() + tickEveryMs() >= deadline || !(await workBusy())) return ticks;
    const wait = tickEveryMs() - (Date.now() - started);
    if (wait > 0) await sleep(wait);
  }
}

/** The scheduler may authenticate with CRON_SECRET or with the database's own scheduler token. */
export async function kickAuthorized(authorization: string): Promise<boolean> {
  const secret = process.env.CRON_SECRET;
  if (secret && safeEqual(authorization, `Bearer ${secret}`)) return true;
  const row = await maybe<{ token: string }>("SELECT token FROM scheduler_token WHERE id = 1").catch(() => null);
  return !!row?.token && safeEqual(authorization, `Bearer ${row.token}`);
}

/** Drives this hop, then hands the project to a fresh function if it still has work. */
export async function driveAndChain(projectId: string, hop: number, deadline: number): Promise<void> {
  try {
    const busy = await driveProject(projectId, deadline);
    if (!busy || hop + 1 >= MAX_HOPS) return;
    const { config } = await import("./config");
    const base = config.appUrl.startsWith("http://localhost") ? null : config.appUrl;
    const secret = process.env.CRON_SECRET;
    if (!base || !secret) {
      console.warn("[drive] APP_URL or CRON_SECRET not set; the scheduled tick will finish this project");
      return;
    }
    const res = await fetch(`${base}/api/cron/drive?project=${encodeURIComponent(projectId)}&hop=${hop + 1}`, {
      headers: { authorization: `Bearer ${secret}` },
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) console.error(`[drive] hand-off failed: ${res.status}`);
  } catch (e) {
    console.error("[drive] failed", e);
  }
}
