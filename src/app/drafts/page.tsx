import Link from "next/link";
import { AutoRefresh } from "@/components/AutoRefresh";
import { Flash } from "@/components/Flash";
import { Icon } from "@/components/Icon";
import { Page } from "@/components/Page";
import { requireUser } from "@/lib/server/auth";
import { costsFor, MODE_LABEL, studioProjects, studioVideos } from "@/lib/server/studio";
import { fmtUsd } from "@/lib/server/usage";
import { badgeClass, fmtDate, STATUS_LABEL, thumbUrl } from "@/lib/server/views";

/** Content Studio · Draft: everything not posted yet, plus every project. */
export default async function Drafts({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const { businessId } = await requireUser();
  const [projects, videos] = await Promise.all([studioProjects(businessId), studioVideos(businessId)]);
  const costOf = await costsFor([...projects.map((p) => p.id), ...videos.map((v) => v.project_id)]);
  const ready = videos.filter((v) => v.publish_state !== "posted");
  const videoProjects = new Set(videos.map((v) => v.project_id));
  const inProgress = projects.filter((p) => !videoProjects.has(p.id) && !["complete"].includes(p.status));
  const busy = projects.some((p) => ["rendering", "assembling", "qa"].includes(p.status));
  const costLine = (projectId: string) => {
    const c = costOf(projectId);
    return (
      <div className="small" title={`Video renders ${fmtUsd(c.video)} + Rample ${fmtUsd(c.claude)} + voice ${fmtUsd(c.voice)}`}>
        <strong>{fmtUsd(c.total)}</strong> API cost
        <span className="muted"> (video {fmtUsd(c.video)} · Rample {fmtUsd(c.claude)} · voice {fmtUsd(c.voice)})</span>
      </div>
    );
  };
  return (
    <Page section="studio" active="draft" crumbs={["Content Studio", "Marketing"]} title="Draft"
      actions={<Link href="/dashboard" className="btn primary"><Icon name="plus" size="sm" /> Create new video</Link>}>
      <AutoRefresh active={busy} />
      <Flash searchParams={await searchParams} />

      <h2 style={{ marginTop: 0 }}>Ready to post</h2>
      {ready.length === 0 ? <div className="empty">Finished videos that are not posted yet appear here.</div> : (
        <div className="vgrid">
          {ready.map((v) => (
            <Link key={v.id} href={`/projects/${v.project_id}`} className="vcard">
              {v.poster_path ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={thumbUrl(v.poster_path)} alt="" />
              ) : <div className="ph" />}
              <div className="t">{v.title}</div>
              <div className="row small">
                <span className={badgeClass(v.publish_state)}>{STATUS_LABEL[v.publish_state] ?? v.publish_state}</span>
                {v.job_status === "failed" && <span className="badge bad">Posting failed</span>}
                {v.review_status === "pending" && <span className="badge bad">Needs review</span>}
                <span className="badge">{v.origin === "auto" ? "Scheduled" : v.origin === "suggested" ? "Suggested idea" : "Manual"}</span>
              </div>
              <div className="small muted" style={{ margin: "6px 0 2px" }}>{fmtDate(v.created_at)}</div>
              {costLine(v.project_id)}
            </Link>
          ))}
        </div>
      )}

      {inProgress.length > 0 && (
        <>
          <h2>In progress</h2>
          <div className="vgrid">
            {inProgress.map((p) => (
              <Link key={p.id} href={`/projects/${p.id}`} className="vcard">
                <div className="t" style={{ marginTop: 0 }}>{p.title}</div>
                <div className="row small">
                  <span className={badgeClass(p.status)}>{STATUS_LABEL[p.status] ?? p.status}</span>
                  <span className="badge">{MODE_LABEL(p.origin)}</span>
                </div>
                <div className="small muted" style={{ margin: "6px 0 2px" }}>Started {fmtDate(p.created_at)}</div>
                {costLine(p.id)}
              </Link>
            ))}
          </div>
        </>
      )}

      <h2>All projects</h2>
      <div className="card">
        {projects.length === 0 ? <p className="muted">No projects yet.</p> : (
          <table>
            <thead><tr><th>Title</th><th>Mode</th><th>Status</th><th>Versions</th><th>API cost</th><th>Started</th></tr></thead>
            <tbody>
              {projects.map((p) => (
                <tr key={p.id}>
                  <td><Link href={`/projects/${p.id}`}>{p.title}</Link></td>
                  <td>{MODE_LABEL(p.origin)}</td>
                  <td><span className={badgeClass(p.status)}>{STATUS_LABEL[p.status] ?? p.status}</span></td>
                  <td>{p.current_version}</td>
                  <td title={`Video renders ${fmtUsd(costOf(p.id).video)} + Rample ${fmtUsd(costOf(p.id).claude)} + voice ${fmtUsd(costOf(p.id).voice)}`}>{fmtUsd(costOf(p.id).total)}</td>
                  <td className="small">{fmtDate(p.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </Page>
  );
}
