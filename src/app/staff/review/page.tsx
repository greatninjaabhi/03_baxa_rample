import { rejectProjectAction, reviewerApproveAction, reviewerRejectAction, sendBackAction, technicalDecisionAction } from "../../actions";
import { Flash } from "@/components/Flash";
import { Submit } from "@/components/Submit";
import { validatePick } from "@/lib/core/router-rules";
import { requireSignedIn } from "@/lib/server/auth";
import { q } from "@/lib/server/db";
import type { FinalVideo } from "@/lib/server/pipeline/assemble";
import { reviewIssueCount } from "@/lib/server/pipeline/review";
import { getScenes, type SceneRow } from "@/lib/server/pipeline/storyboard";
import { getRegistry } from "@/lib/server/repo";
import { signedUrl } from "@/lib/server/storage";
import { fmtDate, thumbUrl } from "@/lib/server/views";
import { Page } from "@/components/Page";

type VideoRow = FinalVideo & { title: string; business_name: string; origin: string; facts_used: string[] | null; reason_tech: unknown };

export default async function ReviewTab({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  await requireSignedIn();
  const registry = await getRegistry();
  const name = (m: string | null) => registry.find((x) => x.model_id === m)?.display_name ?? m ?? "none";
  const pending = await q<VideoRow>(
    `SELECT f.*, p.title, b.name AS business_name, p.origin, c.facts_used FROM final_videos f JOIN projects p ON p.id = f.project_id
     JOIN business_profiles b ON b.id = p.business_id LEFT JOIN concepts c ON c.id = p.concept_id
     WHERE f.review_status = 'pending' AND p.deleted_at IS NULL ORDER BY f.created_at`,
  );
  const technical = await q<VideoRow>(
    `SELECT DISTINCT ON (f.project_id) f.*, p.title, b.name AS business_name, p.origin, NULL AS facts_used FROM final_videos f JOIN projects p ON p.id = f.project_id
     JOIN business_profiles b ON b.id = p.business_id
     WHERE p.status = 'needs_review' AND p.deleted_at IS NULL AND f.file_path IS NOT NULL ORDER BY f.project_id, f.created_at DESC`,
  );
  const technicalFailed = technical.filter((f) => f.technical_check_status === "failed");
  const stuckScenes = await q<SceneRow & { project_id: string; title: string; business_name: string; origin: string; crop_path: string }>(
    `SELECT s.*, p.id AS project_id, p.title, b.name AS business_name, p.origin, a.crop_path FROM scenes s
     JOIN storyboard_versions v ON v.id = s.storyboard_version_id JOIN projects p ON p.id = v.project_id
     JOIN business_profiles b ON b.id = p.business_id JOIN assets a ON a.id = s.background_asset_id
     WHERE s.render_status IN ('needs_review', 'failed') AND v.state = 'in_review' AND p.deleted_at IS NULL`,
  );
  const issues = await reviewIssueCount();
  // Any stopped video not covered by a section above still gets a card, so the count always matches what is shown.
  const shown = new Set([...pending.map((v) => v.project_id), ...stuckScenes.map((s) => s.project_id), ...technicalFailed.map((v) => v.project_id)]);
  const otherStopped = (
    await q<{ id: string; title: string; business_name: string; failure_reason: string | null }>(
      `SELECT p.id, p.title, b.name AS business_name, p.failure_reason FROM projects p JOIN business_profiles b ON b.id = p.business_id
       WHERE p.status = 'needs_review' AND p.deleted_at IS NULL ORDER BY p.updated_at`,
    )
  ).filter((p) => !shown.has(p.id));
  const sceneJobs = async (sceneId: string) => q<{ model_id: string; status: string; error: string | null; attempt_number: number }>("SELECT * FROM render_jobs WHERE scene_id = $1 ORDER BY attempt_number", [sceneId]);

  const panelData = new Map<string, { scenes: SceneRow[]; photos: { id: string; crop_path: string }[] }>();
  for (const v of [...pending, ...technicalFailed]) {
    const scenes = await getScenes(v.storyboard_version_id);
    const photos = await q<{ id: string; crop_path: string }>("SELECT id, crop_path FROM assets WHERE id IN (SELECT jsonb_array_elements_text($1::jsonb))", [JSON.stringify(scenes.map((x) => x.background_asset_id))]);
    panelData.set(v.id, { scenes, photos });
  }
  const jobsByScene = new Map<string, Awaited<ReturnType<typeof sceneJobs>>>();
  for (const sc of stuckScenes) jobsByScene.set(sc.id, await sceneJobs(sc.id));

  const VideoPanel = ({ v }: { v: VideoRow }) => {
    const { scenes, photos } = panelData.get(v.id)!;
    return (
      <div className="two">
        <div>
          <video className="final" src={signedUrl(v.file_path, 3600) ?? undefined} controls playsInline preload="metadata" />
        </div>
        <div className="stack small">
          <div><strong>Caption:</strong> {v.caption} <span className="muted">{v.hashtags.join(" ")}</span></div>
          {v.facts_used && <div><strong>Facts the concept used:</strong> {v.facts_used.join(", ") || "none"}</div>}
          <div className="thumbs">
            {scenes.map((sc) => {
              const ph = photos.find((x) => x.id === sc.background_asset_id);
              return (
                <figure key={sc.id}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  {ph && <img src={thumbUrl(ph.crop_path)} alt="source photo" />}
                  <figcaption>{sc.scene_order}. {sc.treatment === "animate" ? name(sc.model_id) : sc.treatment.replace(/_/g, " ")}</figcaption>
                </figure>
              );
            })}
          </div>
        </div>
      </div>
    );
  };

  return (
    <Page section="team" active="review" crumbs={["Team"]} title="Review tab">
      <p className="muted">
        Only videos with a major problem come here: a scene that could not be rendered on any model, or a video that failed its
        technical check twice. Everything else finishes and posts on its own; there is nothing to accept.
      </p>
      <Flash searchParams={await searchParams} />
      {issues === 0 ? (
        <div className="alert ok"><strong>Nothing needs your attention.</strong> Videos are finishing on their own.</div>
      ) : (
        <div className="alert error">
          <strong>{issues === 1 ? "1 video needs" : `${issues} videos need`} you.</strong> Each one below says what went wrong and what to do. A video stays stopped until you act.
        </div>
      )}

      {pending.length > 0 && <h2>Older Auto-post videos still waiting for approval ({pending.length})</h2>}
      {pending.length > 0 && <p className="small muted">These were queued before the reviewer step was removed. Approve or reject them once; new videos skip this step.</p>}
      {pending.map((v) => {
        const scenes = panelData.get(v.id)!.scenes.filter((x) => x.treatment === "animate");
        return (
          <div key={v.id} className="card stack">
            <div className="row"><strong>{v.business_name}</strong> · {v.title} <span className="muted small">{fmtDate(v.created_at)}</span></div>
            <VideoPanel v={v} />
            <div className="row">
              <form action={reviewerApproveAction} className="row">
                <input type="hidden" name="final_video_id" value={v.id} />
                <input type="text" name="notes" placeholder="Notes (optional)" />
                <Submit className="primary">Approve</Submit>
              </form>
              <form action={reviewerRejectAction} className="row">
                <input type="hidden" name="final_video_id" value={v.id} />
                <input type="text" name="notes" placeholder="Why reject?" required />
                <Submit className="danger">Reject</Submit>
              </form>
            </div>
            {scenes.length > 0 && (
              <form action={sendBackAction} className="row small">
                <input type="hidden" name="final_video_id" value={v.id} />
                <span>Send a scene back:</span>
                <select name="scene_id">{scenes.map((s) => <option key={s.id} value={s.id}>Scene {s.scene_order} ({name(s.model_id)})</option>)}</select>
                <select name="model_id">{registry.filter((m) => validatePick(m.model_id, scenes[0], registry).ok).map((m) => <option key={m.model_id} value={m.model_id}>{m.display_name}</option>)}</select>
                <input type="text" name="notes" placeholder="What is wrong?" />
                <Submit>Re-render on this model</Submit>
              </form>
            )}
          </div>
        );
      })}

      {stuckScenes.length > 0 && <h2>Scenes that could not be rendered ({stuckScenes.length})</h2>}
      {stuckScenes.map((s) => {
        const jobs = jobsByScene.get(s.id) ?? [];
        const options = registry.filter((m) => validatePick(m.model_id, s, registry).ok && !jobs.some((j) => j.model_id === m.model_id));
        return (
          <div key={s.id} className="card stack small">
            <div className="row"><strong>{s.business_name}</strong> · {s.title} · scene {s.scene_order} ({s.shot_type.replace(/_/g, " ")}, {Number(s.duration_s)}s)</div>
            <div className="alert warn" style={{ margin: 0 }}>
              <strong>What happened:</strong> every model tried for this scene failed, so the video is stopped.{" "}
              <strong>What to do:</strong> {jobs.length < 3 && options.length > 0 ? "re-render it on another model, or stop the video." : "no model is left to try; stop the video and make a new one with a different photo."}
            </div>
            <div className="row">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={thumbUrl(s.crop_path)} alt="source" style={{ width: 90, aspectRatio: "9/16", objectFit: "cover", borderRadius: 6 }} />
              <ul>{jobs.map((j) => <li key={j.attempt_number}>Attempt {j.attempt_number}: {name(j.model_id)} · {j.status}{j.error ? ` · ${j.error}` : ""}</li>)}{s.route_flag && <li>Flag: {s.route_flag}</li>}</ul>
            </div>
            <div className="row">
              {jobs.length < 3 && options.length > 0 && (
                <form action={sendBackAction} className="row">
                  <input type="hidden" name="scene_id" value={s.id} />
                  <select name="model_id">{options.map((m) => <option key={m.model_id} value={m.model_id}>{m.display_name}</option>)}</select>
                  <Submit>Re-render</Submit>
                </form>
              )}
              <form action={rejectProjectAction} className="row"><input type="hidden" name="project_id" value={s.project_id} /><input type="text" name="notes" placeholder="Reason" /><Submit className="danger">Stop this video</Submit></form>
            </div>
          </div>
        );
      })}

      {technicalFailed.length > 0 && <h2>Videos that failed the technical check twice ({technicalFailed.length})</h2>}
      {technicalFailed.map((v) => (
        <div key={v.id} className="card stack">
          <div className="row"><strong>{v.business_name}</strong> · {v.title}</div>
          <div className="alert warn small" style={{ margin: 0 }}>
            <strong>What happened:</strong> {(v.technical_check_detail.failures ?? []).join("; ") || "the finished file did not pass the size, length or audio check"}.{" "}
            <strong>What to do:</strong> watch it below, then approve it anyway if it looks right, or reject it.
          </div>
          <VideoPanel v={v} />
          <div className="row">
            <form action={technicalDecisionAction} className="row"><input type="hidden" name="final_video_id" value={v.id} /><input type="hidden" name="decision" value="approve" /><Submit className="primary">Approve anyway</Submit></form>
            <form action={technicalDecisionAction} className="row"><input type="hidden" name="final_video_id" value={v.id} /><input type="hidden" name="decision" value="reject" /><input type="text" name="notes" placeholder="Reason" /><Submit className="danger">Reject</Submit></form>
          </div>
        </div>
      ))}

      {otherStopped.length > 0 && <h2>Other stopped videos ({otherStopped.length})</h2>}
      {otherStopped.map((p) => (
        <div key={p.id} className="card stack small">
          <div className="row"><strong>{p.business_name}</strong> · <a href={`/projects/${p.id}`}>{p.title}</a></div>
          <div className="alert warn" style={{ margin: 0 }}>
            <strong>What happened:</strong> {p.failure_reason || "this video stopped and could not finish on its own"}.{" "}
            <strong>What to do:</strong> open it to see the details, or stop it so a new video can be made.
          </div>
          <form action={rejectProjectAction} className="row"><input type="hidden" name="project_id" value={p.id} /><input type="text" name="notes" placeholder="Reason" /><Submit className="danger">Stop this video</Submit></form>
        </div>
      ))}
    </Page>
  );
}
