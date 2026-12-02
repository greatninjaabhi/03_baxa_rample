import Link from "next/link";
import { AutoRefresh } from "@/components/AutoRefresh";
import { Flash } from "@/components/Flash";
import { Icon } from "@/components/Icon";
import { Page } from "@/components/Page";
import { requireUser } from "@/lib/server/auth";
import { needsYou, NEEDS_YOU_TEXT, studioProjects, studioVideos, type StudioVideo } from "@/lib/server/studio";
import { badgeClass, fmtDate, STATUS_LABEL, thumbUrl } from "@/lib/server/views";
import { ProgressBar, Spinner } from "@/components/Progress";

const MAKING = ["brief", "storyboard", "rendering", "qa", "assembling"];
const HOW = (origin: string) => (origin === "auto" ? "Auto-posting" : origin === "suggested" ? "From an idea" : "Made by you");

/** My videos: what needs you, what is being made, what is ready, and what is posted. */
export default async function MyVideos({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const { businessId } = await requireUser();
  const [projects, videos, waiting] = await Promise.all([studioProjects(businessId), studioVideos(businessId), needsYou(businessId)]);
  const waitingIds = new Set(waiting.map((w) => w.projectId));
  const withVideo = new Set(videos.map((v) => v.project_id));
  const making = projects.filter((p) => !withVideo.has(p.id) && MAKING.includes(p.status) && !waitingIds.has(p.id));
  const posted = videos.filter((v) => v.publish_state === "posted");
  const notPosted = videos.filter((v) => v.publish_state !== "posted" && !waitingIds.has(v.project_id));
  const busy = projects.some((p) => ["rendering", "assembling", "qa"].includes(p.status));
  // Finished videos that Rample is updating right now (after an edit).
  const updating = new Set(projects.filter((p) => ["rendering", "assembling", "qa"].includes(p.status)).map((p) => p.id));
  const thumb = (v: StudioVideo, badge: React.ReactNode, extra?: React.ReactNode) => (
    <div key={v.id}>
      <Link href={`/projects/${v.project_id}`} className="vthumb">
        {v.poster_path ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img className="vimg" src={thumbUrl(v.poster_path)} alt="" />
        ) : <div className="vimg" />}
        <div className="vt">{v.title}</div>
      </Link>
      <div className="vs">{badge}</div>
      {extra}
    </div>
  );

  return (
    <Page title="My videos" actions={<Link href="/create" className="btn primary lg"><Icon name="plus" size="sm" /> New video</Link>}>
      <AutoRefresh active={busy} />
      <Flash searchParams={await searchParams} />

      {waiting.length > 0 && (
        <>
          <h2 style={{ marginTop: 0 }}>Waiting for you</h2>
          {waiting.map((w) => {
            const t = NEEDS_YOU_TEXT[w.kind];
            return (
              <section key={`${w.projectId}-${w.kind}`} className="card todo">
                {w.poster ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img className="todo-media" src={thumbUrl(w.poster)} alt="" />
                ) : <span className="todo-media" />}
                <div className="todo-text">
                  {updating.has(w.projectId)
                    ? <span className="badge accent inline-wait"><Spinner size={12} /> Updating…</span>
                    : <span className={w.kind === "problem" || w.kind === "post_failed" ? "badge bad" : "badge warn"}>{t.badge}</span>}
                  <h3>{t.line(w.title)}</h3>
                  <p>{t.sub}</p>
                </div>
                <Link href={`/projects/${w.projectId}`} className="btn primary lg">{t.button}</Link>
              </section>
            );
          })}
        </>
      )}

      {making.length > 0 && (
        <>
          <h2>Being made</h2>
          <div className="vthumbs">
            {making.map((p) => (
              <Link key={p.id} href={`/projects/${p.id}`} className="vthumb">
                <div className="vimg" style={{ display: "grid", placeItems: "center", color: "var(--muted)" }}><Spinner size={34} label="Being made" /></div>
                <ProgressBar label={`${p.title} is being made`} />
                <div className="vt">{p.title}</div>
                <div className="vs"><span className={badgeClass(p.status)}>{STATUS_LABEL[p.status] ?? p.status}</span></div>
              </Link>
            ))}
          </div>
        </>
      )}

      <h2 style={waiting.length || making.length ? undefined : { marginTop: 0 }}>Not posted</h2>
      {notPosted.length === 0 ? <div className="empty">Finished videos you haven’t posted show up here.</div> : (
        <div className="vthumbs">
          {notPosted.map((v) => thumb(v,
            updating.has(v.project_id) ? <span className="badge accent inline-wait"><Spinner size={12} /> Updating…</span>
            : v.job_status === "queued" || v.job_status === "publishing" || v.publish_state === "approved" ? <span className="badge accent">Posting soon</span>
              : <span className={badgeClass(v.publish_state)}>{STATUS_LABEL[v.publish_state] ?? v.publish_state}</span>,
            <div className="small muted" style={{ marginTop: 4 }}>{fmtDate(v.created_at)}</div>,
          ))}
        </div>
      )}

      <h2 id="posted">Posted</h2>
      {posted.length === 0 ? (
        <div className="empty">Nothing posted yet. Videos you post to Instagram show up here.</div>
      ) : (
        <div className="vthumbs">
          {posted.map((v) => thumb(v, <span className="badge good"><span className="pip" /> Live</span>, (
            <div className="small" style={{ marginTop: 4 }}>
              <span className="muted">{fmtDate(v.published_at ?? v.created_at)}</span>
              {v.permalink && <> · <a href={v.permalink} target="_blank" rel="noreferrer">See on Instagram</a></>}
            </div>
          )))}
        </div>
      )}

      {projects.length > 0 && (
        <details className="more" style={{ marginTop: 30 }}>
          <summary>Every video as a list <span className="muted">{projects.length}</span></summary>
          <div className="more-body">
            <table>
              <thead><tr><th>Video</th><th>How it was made</th><th>Where it is</th><th>Started</th></tr></thead>
              <tbody>
                {projects.map((p) => (
                  <tr key={p.id}>
                    <td><Link href={`/projects/${p.id}`}>{p.title}</Link></td>
                    <td>{HOW(p.origin)}</td>
                    <td><span className={badgeClass(p.status)}>{STATUS_LABEL[p.status] ?? p.status}</span></td>
                    <td className="small">{fmtDate(p.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </Page>
  );
}
