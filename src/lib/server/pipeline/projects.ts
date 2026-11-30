// FR-36: owners delete a whole project; in-flight provider jobs are cancelled where the provider allows it.
import { audit } from "../audit";
import { q } from "../db";
import { removeFile } from "../storage";
import { cancelProjectJobs } from "./render";
import { getProject } from "./storyboard";

export async function deleteProject(projectId: string, businessId: string, actor: string): Promise<{ cancelled: number; notCancellable: number }> {
  const p = await getProject(projectId, businessId);
  const posting = await q("SELECT 1 FROM publish_jobs pj JOIN final_videos f ON f.id = pj.final_video_id WHERE f.project_id = $1 AND pj.status = 'publishing'", [projectId]);
  if (posting.length) throw new Error("A post is being published right now. Try again in a few minutes.");
  const result = await cancelProjectJobs(projectId);
  await q("UPDATE publish_jobs SET status = 'failed', error = 'project deleted' WHERE status IN ('queued','held') AND final_video_id IN (SELECT id FROM final_videos WHERE project_id = $1)", [projectId]);
  const files = await q<{ file_path: string | null; poster_path: string | null }>("SELECT file_path, poster_path FROM final_videos WHERE project_id = $1", [projectId]);
  for (const f of files) {
    await removeFile(f.file_path);
    await removeFile(f.poster_path);
  }
  await q("UPDATE final_videos SET file_path = NULL, poster_path = NULL WHERE project_id = $1", [projectId]);
  await q("UPDATE projects SET deleted_at = now(), status = 'deleted', updated_at = now() WHERE id = $1", [projectId]);
  if (p.run_id) await q("UPDATE automation_runs SET status = 'done', finished_at = COALESCE(finished_at, now()) WHERE id = $1", [p.run_id]);
  await audit(actor, "project.deleted", "project", projectId, result);
  return result;
}
