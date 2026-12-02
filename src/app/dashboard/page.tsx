import Link from "next/link";
import { Flash } from "@/components/Flash";
import { Icon } from "@/components/Icon";
import { Page } from "@/components/Page";
import { requireUser } from "@/lib/server/auth";
import { getBusiness, getLibraryStatus } from "@/lib/server/repo";
import { weekStatus } from "@/lib/server/pipeline/status";
import { needsYou, NEEDS_YOU_TEXT, studioProjects, studioVideos } from "@/lib/server/studio";
import { fmtDate, notifications, thumbUrl } from "@/lib/server/views";

const MAKING = ["brief", "storyboard", "rendering", "qa", "assembling"];

/** Home: what needs the owner, a way to make a video, and this week's auto-posting. */
export default async function Home({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const { businessId } = await requireUser();
  const [b, lib, waiting, videos, projects, week, notes] = await Promise.all([
    getBusiness(businessId), getLibraryStatus(businessId), needsYou(businessId), studioVideos(businessId), studioProjects(businessId), weekStatus(businessId), notifications(businessId, 6),
  ]);
  const withVideo = new Set(videos.map((v) => v.project_id));
  const making = projects.filter((p) => !withVideo.has(p.id) && MAKING.includes(p.status) && !waiting.some((w) => w.projectId === p.id));
  const waitingIds = new Set(waiting.map((w) => w.projectId));
  const recent = videos.slice(0, 5);
  const autoOn = b.automatic_mode_setting !== "off";
  const hour = new Date().getHours();
  const hello = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";

  return (
    <Page title={`${hello}${b.name ? `, ${b.name}` : ""}`} intro="Here’s what’s happening with your videos.">
      <div className="center-wide">
        <Flash searchParams={await searchParams} />

        {!b.name && (
          <div className="alert info">Start with <Link href="/profile">My business</Link>: your name, what you sell and your prices. Videos only say what is written there.</div>
        )}
        {!lib.meetsMinimum && (
          <section className="card todo">
            <span className="todo-media" style={{ display: "grid", placeItems: "center" }}><Icon name="image" size="lg" /></span>
            <div className="todo-text">
              <span className="badge warn">Before your first video</span>
              <h3>Add a few photos of your business</h3>
              <p>{lib.eligibleCount} of 6 photos so far. Rample makes every video from your real photos.</p>
            </div>
            <Link href="/onboarding" className="btn primary lg">Add photos</Link>
          </section>
        )}

        {waiting.slice(0, 3).map((w) => {
          const t = NEEDS_YOU_TEXT[w.kind];
          return (
            <section key={`${w.projectId}-${w.kind}`} className="card todo">
              {w.poster ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img className="todo-media" src={thumbUrl(w.poster)} alt="" />
              ) : <span className="todo-media" />}
              <div className="todo-text">
                <span className={w.kind === "problem" || w.kind === "post_failed" ? "badge bad" : "badge warn"}>{t.badge}</span>
                <h3>{t.line(w.title)}</h3>
                <p>{t.sub}</p>
              </div>
              <Link href={`/projects/${w.projectId}`} className="btn primary lg">{t.button}</Link>
            </section>
          );
        })}
        {waiting.length > 3 && <p className="small"><Link href="/drafts">See all {waiting.length} things waiting for you</Link></p>}

        <div className="home-grid">
          <section className="card">
            <h2 style={{ margin: "0 0 6px" }}>Make a new video</h2>
            <p className="muted grow">Tell Rample what to promote. It uses your photos and is usually ready in a few minutes.</p>
            {making.length > 0 && (
              <p className="small" style={{ margin: "0 0 14px" }}>
                <span className="badge accent">Being made</span>{" "}
                {making.slice(0, 2).map((p, i) => <span key={p.id}>{i > 0 && ", "}<Link href={`/projects/${p.id}`}>{p.title}</Link></span>)}
                {making.length > 2 && ` and ${making.length - 2} more`}
              </p>
            )}
            <Link href="/create" className="btn primary xl block"><Icon name="plus" size="sm" /> Make a video</Link>
          </section>

          <section className="card">
            <div className="row spread">
              <h2 style={{ margin: 0 }}>Auto-posting</h2>
              <span className={autoOn && !b.paused ? "badge good" : b.paused ? "badge warn" : "badge"}>{!autoOn ? "Off" : b.paused ? "Paused" : "On"}</span>
            </div>
            <p className="muted" style={{ margin: "8px 0 0" }}>
              {!autoOn
                ? "Turn it on and Rample makes and posts videos for you every week."
                : `${b.automatic_mode_setting === "review_first" ? "Rample asks you before each video posts." : "Rample posts each video once it passes its checks."} ${week.schedule}.`}
            </p>
            <ul className="sched grow">
              {week.last && <li><span className={week.last.tone === "good" ? "dotmark done" : "dotmark"}>{week.last.tone === "good" ? "✓" : "•"}</span><div><strong>Last video</strong><div className="small muted">{week.last.text}</div></div></li>}
              {autoOn && <li><span className="dotmark">•</span><div><strong>Next video</strong><div className="small muted">{week.next.text}</div></div></li>}
            </ul>
            <Link href="/marketing" className="btn lg block" style={{ marginTop: 12 }}>{autoOn ? "Change auto-posting" : "Set up auto-posting"}</Link>
          </section>
        </div>

        <div className="row spread" style={{ marginTop: 30 }}>
          <h2 style={{ margin: 0 }}>Your recent videos</h2>
          {videos.length > 0 && <Link href="/drafts">See all</Link>}
        </div>
        {recent.length === 0 ? (
          <div className="empty" style={{ marginTop: 14 }}>Your videos will show up here. <Link href="/create">Make your first one</Link>.</div>
        ) : (
          <div className="vthumbs" style={{ marginTop: 14 }}>
            {recent.map((v) => (
              <Link key={v.id} href={`/projects/${v.project_id}`} className="vthumb">
                {v.poster_path ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img className="vimg" src={thumbUrl(v.poster_path)} alt="" />
                ) : <div className="vimg" />}
                <div className="vt">{v.title}</div>
                <div className="vs">
                  {v.publish_state === "posted" ? <span className="badge good">Posted</span>
                    : waitingIds.has(v.project_id) ? <span className="badge warn">Needs you</span>
                    : v.job_status === "queued" || v.job_status === "publishing" || v.publish_state === "approved" ? <span className="badge accent">Posting soon</span>
                    : <span className="badge">Not posted</span>}
                </div>
              </Link>
            ))}
          </div>
        )}

        {notes.length > 0 && (
          <details className="more" style={{ marginTop: 28 }}>
            <summary>Recent updates <span className="muted">{notes.length}</span></summary>
            <div className="more-body">
              <ul className="small" style={{ margin: 0 }}>
                {notes.map((n) => <li key={n.id}><span className="muted">{fmtDate(n.created_at)}:</span> {n.link ? <a href={n.link}>{n.message}</a> : n.message}</li>)}
              </ul>
            </div>
          </details>
        )}
      </div>
    </Page>
  );
}
