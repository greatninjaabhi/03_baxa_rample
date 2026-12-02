// Job runner: advances every pipeline without anyone keeping a page open
// (PRD Section 4; Section 15 gap). Runs in-process every few seconds
// (instrumentation.ts), from `npm run worker`, or from the /api/cron/tick route.
import { pollCompositions } from "./music";
import { audit } from "./audit";
import { getDb } from "./db";
import { advanceVersions, applyComposedTrack } from "./pipeline/assemble";
import { expireAwaiting, expirePlans, schedulerTick, sweepStuckRuns } from "./pipeline/automation";
import { deliverNotifications, sendExpiryReminders } from "./pipeline/notify";
import { runVisualQaStep } from "./pipeline/qa";
import { processPublishJobs } from "./pipeline/publish";
import { pollSubmittedJobs, processQueuedJobs } from "./pipeline/render";
import { checkConnections } from "./pipeline/social";

const g = globalThis as unknown as { __rampleTick?: Promise<TickResult> | null; __rampleLoop?: NodeJS.Timeout };

export interface TickResult {
  swept: number;
  scheduled: number;
  checked: number;
  emailed: number;
  submitted: number;
  polled: number;
  advanced: number;
  published: number;
  expired: number;
}

async function step<T>(name: string, fn: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    console.error(`[tick] ${name} failed`, e);
    await audit("worker", "tick.error", "worker", name, { error: String(e).slice(0, 500) }).catch(() => undefined);
    return fallback;
  }
}

export async function tick(now = new Date()): Promise<TickResult> {
  if (g.__rampleTick) return g.__rampleTick; // one tick at a time per process
  g.__rampleTick = (async () => {
    await getDb();
    // AM4-3: recover runs stuck in "running" before the scheduler looks for due businesses.
    const swept = await step("sweeper", () => sweepStuckRuns(now), 0);
    const scheduled = await step("scheduler", () => schedulerTick(now), 0);
    const submitted = await step("render.submit", () => processQueuedJobs(now), 0);
    const polled = await step("render.poll", () => pollSubmittedJobs(now), 0);
    // Music being composed for videos: stored when ready, and applied to a finished video that asked for it.
    await step("music", () => pollCompositions(now, applyComposedTrack), 0);
    let advanced = await step("assembly", () => advanceVersions(now), 0);
    // AM4-8: the visual check is its own step, then assembly picks up the checked versions.
    const checked = await step("visual_qa", () => runVisualQaStep(), 0);
    if (checked) advanced += await step("assembly", () => advanceVersions(now), 0);
    const published = await step("publish", () => processPublishJobs(now), 0);
    const expired = await step("expire", () => expireAwaiting(now), 0);
    await step("plans", () => expirePlans(now), 0);
    await step("reminders", () => sendExpiryReminders(now), 0);
    await step("connections", () => checkConnections(), undefined);
    // AM4-10: email delivery never breaks the tick.
    const emailed = await step("email", () => deliverNotifications(now), 0);
    return { swept, scheduled, checked, emailed, submitted, polled, advanced, published, expired };
  })();
  try {
    return await g.__rampleTick;
  } finally {
    g.__rampleTick = null;
  }
}

export function startLoop(intervalMs = Number(process.env.WORKER_INTERVAL_MS ?? 4000)): void {
  if (g.__rampleLoop) return;
  g.__rampleLoop = setInterval(() => void tick().catch((e) => console.error("[tick]", e)), intervalMs);
}
