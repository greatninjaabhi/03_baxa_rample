// Read helpers for the Content Studio lists (Draft and Posted pages).
import { q } from "./db";
import { projectCosts } from "./usage";

export interface StudioProject { id: string; title: string; origin: string; status: string; current_version: number; created_at: Date }
export interface StudioVideo {
  id: string; project_id: string; title: string; origin: string; poster_path: string | null; publish_state: string;
  review_status: string; technical_check_status: string; duration_s: number | null; created_at: Date;
  permalink: string | null; published_at: Date | null; job_status: string | null;
}

export async function studioProjects(businessId: string): Promise<StudioProject[]> {
  return q<StudioProject>(
    "SELECT id, title, origin, status, current_version, created_at FROM projects WHERE business_id = $1 AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 30",
    [businessId],
  );
}

/** The latest finished video of each project, newest first, with its Instagram post if any. */
export async function studioVideos(businessId: string): Promise<StudioVideo[]> {
  const rows = await q<StudioVideo>(
    `SELECT v.*, pj.permalink, pj.published_at, pj.status AS job_status FROM (
       SELECT DISTINCT ON (f.project_id) f.id, f.project_id, p.title, p.origin, f.poster_path, f.publish_state, f.review_status, f.technical_check_status, f.duration_s, f.created_at
       FROM final_videos f JOIN projects p ON p.id = f.project_id
       WHERE p.business_id = $1 AND p.deleted_at IS NULL AND f.assembly_status = 'done'
       ORDER BY f.project_id, f.created_at DESC
     ) v LEFT JOIN publish_jobs pj ON pj.final_video_id = v.id`,
    [businessId],
  );
  return rows.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
}

export async function costsFor(projectIds: string[]) {
  const costs = await projectCosts([...new Set(projectIds)]);
  return (projectId: string) => costs.get(projectId) ?? { video: 0, claude: 0, voice: 0, total: 0 };
}

export const MODE_LABEL = (origin: string) => (origin === "auto" ? "Automatic" : origin === "suggested" ? "Suggested" : "Manual");

export type NeedsYouKind = "ready" | "approve" | "post_failed" | "plan" | "problem";
export interface NeedsYou { projectId: string; title: string; poster: string | null; kind: NeedsYouKind }

const RECENT_DAYS = 14;

/**
 * What is waiting for the owner, newest first: videos to watch and post (or approve),
 * failed posts, plans to check, and videos that stopped. Shown on Home and counted on
 * the "My videos" tab.
 */
export async function needsYou(businessId: string): Promise<NeedsYou[]> {
  const recent = Date.now() - RECENT_DAYS * 86_400_000;
  const items: NeedsYou[] = [];
  for (const v of await studioVideos(businessId)) {
    const base = { projectId: v.project_id, title: v.title, poster: v.poster_path };
    if (v.job_status === "failed") items.push({ ...base, kind: "post_failed" });
    else if (v.publish_state === "awaiting_approval") items.push({ ...base, kind: "approve" });
    else if (["not_posted", "held"].includes(v.publish_state) && !v.job_status && v.technical_check_status !== "failed" && v.review_status !== "pending" && new Date(v.created_at).getTime() > recent)
      items.push({ ...base, kind: "ready" });
  }
  const unfinished = await q<{ id: string; title: string; status: string; failure_reason: string | null; autopilot: boolean; has_brief: boolean; state: string | null; run_waiting: boolean }>(
    `SELECT p.id, p.title, p.status, p.failure_reason, p.autopilot, (p.improved_brief IS NOT NULL) AS has_brief, sv.state,
            EXISTS (SELECT 1 FROM automation_runs r WHERE r.id = p.run_id AND r.status = 'awaiting_plan') AS run_waiting
       FROM projects p
       LEFT JOIN LATERAL (SELECT state FROM storyboard_versions WHERE project_id = p.id ORDER BY version DESC LIMIT 1) sv ON true
      WHERE p.business_id = $1 AND p.deleted_at IS NULL AND p.updated_at > now() - interval '${RECENT_DAYS} days'
        AND NOT EXISTS (SELECT 1 FROM final_videos f WHERE f.project_id = p.id AND f.assembly_status = 'done')
      ORDER BY p.updated_at DESC`,
    [businessId],
  );
  for (const p of unfinished) {
    const base = { projectId: p.id, title: p.title, poster: null };
    if (p.failure_reason || ["needs_review", "failed"].includes(p.status)) items.push({ ...base, kind: "problem" });
    else if (p.run_waiting || (!p.autopilot && (["draft", "revised"].includes(p.state ?? "") || (!p.state && p.has_brief)))) items.push({ ...base, kind: "plan" });
  }
  return items;
}

/** What each kind of waiting item says, in plain words. */
export const NEEDS_YOU_TEXT: Record<NeedsYouKind, { badge: string; line: (t: string) => string; sub: string; button: string }> = {
  ready: { badge: "Ready to post", line: (t) => `“${t}” is ready to watch`, sub: "Watch it, then post it to Instagram with one tap.", button: "Watch & post" },
  approve: { badge: "Needs your OK", line: (t) => `“${t}” is waiting for your OK`, sub: "An automatic video. It posts once you give it a thumbs up.", button: "Watch & approve" },
  post_failed: { badge: "Didn’t post", line: (t) => `“${t}” could not be posted`, sub: "Instagram did not accept it. Reconnect or try again; nothing is re-made.", button: "Fix it" },
  plan: { badge: "Plan ready", line: (t) => `The plan for “${t}” is ready`, sub: "Check the scenes and words. Nothing is made until you approve.", button: "Check the plan" },
  problem: { badge: "Needs attention", line: (t) => `“${t}” stopped`, sub: "Something went wrong. Open it to see what happened and try again.", button: "Open it" },
};
