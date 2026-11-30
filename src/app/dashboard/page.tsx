import Link from "next/link";
import { newProjectAction, pickIdeaAction, suggestIdeasAction } from "../actions";
import { AutoRefresh } from "@/components/AutoRefresh";
import { Flash } from "@/components/Flash";
import { Submit } from "@/components/Submit";
import { requireUser } from "@/lib/server/auth";
import { q } from "@/lib/server/db";
import type { ConceptRow } from "@/lib/server/pipeline/concepts";
import { getAssets, getLibraryStatus, getPromotions } from "@/lib/server/repo";
import { fmtUsd, projectCosts } from "@/lib/server/usage";
import { badgeClass, fmtDate, notifications, STATUS_LABEL, thumbUrl } from "@/lib/server/views";

export default async function Dashboard({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const { businessId } = await requireUser();
  const [lib, projects, videos, notes, assets, promos] = await Promise.all([
    getLibraryStatus(businessId),
    q<{ id: string; title: string; origin: string; status: string; current_version: number; created_at: Date }>(
      "SELECT id, title, origin, status, current_version, created_at FROM projects WHERE business_id = $1 AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 30",
      [businessId],
    ),
    q<{ id: string; project_id: string; title: string; origin: string; poster_path: string | null; publish_state: string; review_status: string; technical_check_status: string; created_at: Date }>(
      `SELECT DISTINCT ON (f.project_id) f.id, f.project_id, p.title, p.origin, f.poster_path, f.publish_state, f.review_status, f.technical_check_status, f.created_at
       FROM final_videos f JOIN projects p ON p.id = f.project_id
       WHERE p.business_id = $1 AND p.deleted_at IS NULL AND f.assembly_status = 'done'
       ORDER BY f.project_id, f.created_at DESC`,
      [businessId],
    ),
    notifications(businessId),
    getAssets(businessId),
    getPromotions(businessId),
  ]);
  const latestBatch = await q<ConceptRow>(
    `SELECT * FROM concepts WHERE business_id = $1 AND source = 'suggest' AND batch_id = (
       SELECT batch_id FROM concepts WHERE business_id = $1 AND source = 'suggest' ORDER BY created_at DESC LIMIT 1) ORDER BY created_at`,
    [businessId],
  );
  const assetMap = new Map(assets.map((a) => [a.id, a]));
  const costs = await projectCosts([...new Set([...projects.map((p) => p.id), ...videos.map((v) => v.project_id)])]);
  const costOf = (projectId: string) => costs.get(projectId) ?? { video: 0, claude: 0, voice: 0, total: 0 };
  const describeFact = (f: string) => {
    const [kind, ...rest] = f.split(":");
    const v = rest.join(":");
    if (kind === "promotion") return `your promotion "${promos.find((p) => p.id === v)?.offer_text ?? v}"`;
    if (kind === "service") return `your ${v} service`;
    if (kind === "profile") return `your ${v.replace(/_/g, " ")}`;
    return f;
  };
  const busy = projects.some((p) => ["rendering", "assembling"].includes(p.status));
  videos.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  return (
    <>
      <AutoRefresh active={busy} />
      <h1>Content Studio</h1>
      <Flash searchParams={await searchParams} />
      {!lib.meetsMinimum && <div className="alert warn">Add more photos before making videos: {lib.eligibleCount} of 6 usable photos, {lib.areaCount} of 4 areas. <Link href="/onboarding">Open the photo library</Link></div>}

      <div className="two">
        <form action={newProjectAction} className="card stack">
          <h3>Full video</h3>
          <p className="muted small">Describe the video in one line. Rample writes the brief and storyboard; nothing is rendered until you approve it.</p>
          <input type="text" name="prompt" placeholder='e.g. "$25 Tuesday Fade special" or "Half-price pastries after 3pm"' maxLength={500} required disabled={!lib.meetsMinimum} />
          <Submit className="primary">Start</Submit>
        </form>
        <div className="card stack" id="ideas">
          <h3>Suggest ideas</h3>
          <p className="muted small">Three ideas built from your profile, promotions, and photos. Picking one opens an editable brief.</p>
          <form action={suggestIdeasAction}><Submit>Suggest ideas</Submit></form>
        </div>
      </div>

      {latestBatch.length > 0 && latestBatch.some((c) => !c.picked) && (
        <>
          <h2>Ideas for you</h2>
          <div className="grid">
            {latestBatch.map((c) => (
              <div key={c.id} className="card stack" style={{ margin: 0 }}>
                <span className="badge accent">{c.concept_type.replace(/_/g, " ")}</span>
                <strong>{c.hook_idea}</strong>
                <span className="small muted">{c.rationale}</span>
                <span className="small">{c.facts_used.length ? `Uses ${c.facts_used.map(describeFact).join(", ")}` : "States no prices or dates"}</span>
                <div className="thumbs">
                  {c.suggested_asset_ids.slice(0, 3).map((id) => assetMap.get(id) && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img key={id} src={thumbUrl(assetMap.get(id)!.thumb_path)} alt="" />
                  ))}
                </div>
                {c.picked ? <span className="badge good">Picked</span> : (
                  <form action={pickIdeaAction}><input type="hidden" name="concept_id" value={c.id} /><Submit className="primary">Use this idea</Submit></form>
                )}
              </div>
            ))}
          </div>
        </>
      )}

      <h2>Video suite</h2>
      {videos.length === 0 ? <p className="muted">Finished videos appear here.</p> : (
        <div className="grid">
          {videos.map((v) => (
            <Link key={v.id} href={`/projects/${v.project_id}`} className="card" style={{ margin: 0, textDecoration: "none", color: "inherit" }}>
              {v.poster_path && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={thumbUrl(v.poster_path)} alt="" style={{ width: "100%", aspectRatio: "9/16", objectFit: "cover", borderRadius: 8 }} />
              )}
              <div style={{ marginTop: 6 }}><strong>{v.title}</strong></div>
              <div className="row small">
                <span className={badgeClass(v.publish_state)}>{STATUS_LABEL[v.publish_state] ?? v.publish_state}</span>
                {v.review_status === "pending" && <span className="badge bad">Needs review</span>}
                <span className="badge">{v.origin === "auto" ? "Scheduled" : v.origin === "suggested" ? "Suggested idea" : "Manual"}</span>
              </div>
              <div className="small muted">{fmtDate(v.created_at)}</div>
              <div className="small" title={`Video renders ${fmtUsd(costOf(v.project_id).video)} + Claude ${fmtUsd(costOf(v.project_id).claude)} + voice ${fmtUsd(costOf(v.project_id).voice)}`}>
                <strong>{fmtUsd(costOf(v.project_id).total)}</strong> API cost
                <span className="muted"> (video {fmtUsd(costOf(v.project_id).video)} · Claude {fmtUsd(costOf(v.project_id).claude)} · voice {fmtUsd(costOf(v.project_id).voice)})</span>
              </div>
            </Link>
          ))}
        </div>
      )}

      <h2>Projects</h2>
      <div className="card">
        {projects.length === 0 ? <p className="muted">No projects yet.</p> : (
          <table>
            <thead><tr><th>Title</th><th>Mode</th><th>Status</th><th>Versions</th><th>API cost</th><th>Started</th></tr></thead>
            <tbody>
              {projects.map((p) => (
                <tr key={p.id}>
                  <td><Link href={`/projects/${p.id}`}>{p.title}</Link></td>
                  <td>{p.origin === "auto" ? "Automatic" : p.origin === "suggested" ? "Suggested" : "Manual"}</td>
                  <td><span className={badgeClass(p.status)}>{STATUS_LABEL[p.status] ?? p.status}</span></td>
                  <td>{p.current_version}</td>
                  <td title={`Video renders ${fmtUsd(costOf(p.id).video)} + Claude ${fmtUsd(costOf(p.id).claude)} + voice ${fmtUsd(costOf(p.id).voice)}`}>{fmtUsd(costOf(p.id).total)}</td>
                  <td className="small">{fmtDate(p.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {notes.length > 0 && (
        <>
          <h2>Notifications</h2>
          <div className="card">
            <ul className="small">
              {notes.map((n) => <li key={n.id}>{fmtDate(n.created_at)}: {n.link ? <a href={n.link}>{n.message}</a> : n.message}</li>)}
            </ul>
          </div>
        </>
      )}
    </>
  );
}
