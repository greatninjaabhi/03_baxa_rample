import Link from "next/link";
import { Flash } from "@/components/Flash";
import { Icon } from "@/components/Icon";
import { Page } from "@/components/Page";
import { requireUser } from "@/lib/server/auth";
import { costsFor, studioVideos } from "@/lib/server/studio";
import { fmtUsd } from "@/lib/server/usage";
import { fmtDate, thumbUrl } from "@/lib/server/views";

/** Content Studio · Posted: every video that is live, with links to its results. */
export default async function Posted({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const { businessId } = await requireUser();
  const videos = (await studioVideos(businessId)).filter((v) => v.publish_state === "posted");
  const costOf = await costsFor(videos.map((v) => v.project_id));
  const monthStart = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
  const thisMonth = videos.filter((v) => new Date(v.published_at ?? v.created_at) >= monthStart).length;
  const totalCost = videos.reduce((sum, v) => sum + costOf(v.project_id).total, 0);
  const seconds = videos.reduce((sum, v) => sum + Number(v.duration_s ?? 0), 0);
  return (
    <Page section="studio" active="posted" crumbs={["Content Studio", "Marketing"]} title="Posted"
      actions={<Link href="/dashboard" className="btn primary"><Icon name="plus" size="sm" /> Create new video</Link>}>
      <Flash searchParams={await searchParams} />
      <div className="stats">
        <div className="stat"><div className="k">Videos posted</div><div className="v">{videos.length}</div></div>
        <div className="stat"><div className="k">This month</div><div className="v">{thisMonth}</div></div>
        <div className="stat"><div className="k">Total length</div><div className="v">{Math.round(seconds)}s</div></div>
        <div className="stat"><div className="k">API cost</div><div className="v">{fmtUsd(totalCost)}</div></div>
      </div>
      {videos.length === 0 ? (
        <div className="empty">
          <p>Nothing posted yet. Videos you post to Instagram Reels show up here with their results.</p>
          <Link href="/dashboard" className="btn primary">Create a video</Link>
        </div>
      ) : (
        <div className="vgrid">
          {videos.map((v) => (
            <div key={v.id} className="vcard">
              <Link href={`/projects/${v.project_id}`} style={{ color: "inherit", textDecoration: "none" }}>
                {v.poster_path ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={thumbUrl(v.poster_path)} alt="" />
                ) : <div className="ph" />}
                <div className="t">{v.title}</div>
              </Link>
              <div className="row small">
                <span className="badge good"><span className="pip" /> Live</span>
                <span className="muted">{fmtDate(v.published_at ?? v.created_at)}</span>
              </div>
              <div className="row small" style={{ marginTop: 8 }}>
                <Link href={`/projects/${v.project_id}`} className="link-out">Results</Link>
                {v.permalink && <a href={v.permalink} target="_blank" rel="noreferrer" className="link-out">View post <Icon name="external" size="sm" /></a>}
              </div>
              <div className="small muted" style={{ marginTop: 6 }}>{fmtUsd(costOf(v.project_id).total)} API cost</div>
            </div>
          ))}
        </div>
      )}
    </Page>
  );
}
