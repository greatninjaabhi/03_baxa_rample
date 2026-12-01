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
