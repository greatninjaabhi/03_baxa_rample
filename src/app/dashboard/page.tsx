import Link from "next/link";
import { pickIdeaAction, suggestIdeasAction } from "../actions";
import { CreateForm } from "@/components/CreateForm";
import { Flash } from "@/components/Flash";
import { Icon } from "@/components/Icon";
import { Page } from "@/components/Page";
import { Submit } from "@/components/Submit";
import { photoEligibility } from "@/lib/core/automation-rules";
import { requireUser } from "@/lib/server/auth";
import { config } from "@/lib/server/config";
import { q } from "@/lib/server/db";
import type { ConceptRow } from "@/lib/server/pipeline/concepts";
import { getAssets, getLibraryStatus, getPromotions, liveConnection } from "@/lib/server/repo";
import { fmtDate, notifications, thumbUrl } from "@/lib/server/views";

// "Create & post automatically" writes the brief and storyboard in the request.
export const maxDuration = 300;

/** Content Studio · Create (Figma "1 · Create"). */
export default async function Dashboard({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const { businessId } = await requireUser();
  const [lib, notes, assets, promos, conn] = await Promise.all([
    getLibraryStatus(businessId),
    notifications(businessId),
    getAssets(businessId),
    getPromotions(businessId),
    liveConnection(businessId),
  ]);
  const latestBatch = await q<ConceptRow>(
    `SELECT * FROM concepts WHERE business_id = $1 AND source = 'suggest' AND batch_id = (
       SELECT batch_id FROM concepts WHERE business_id = $1 AND source = 'suggest' ORDER BY created_at DESC LIMIT 1) ORDER BY created_at`,
    [businessId],
  );
  const assetMap = new Map(assets.map((a) => [a.id, a]));
  const describeFact = (f: string) => {
    const [kind, ...rest] = f.split(":");
    const v = rest.join(":");
    if (kind === "promotion") return `your promotion "${promos.find((p) => p.id === v)?.offer_text ?? v}"`;
    if (kind === "service") return `your ${v} service`;
    if (kind === "profile") return `your ${v.replace(/_/g, " ")}`;
    return f;
  };
  const photos = assets.filter((a) => photoEligibility(a).eligible).slice(0, 3).map((a) => thumbUrl(a.thumb_path));
  const instagram = conn?.status === "connected"
    ? { connected: true, label: `@${conn.username}` }
    : config.socialMode === "mock"
      ? { connected: true, label: "demo connection" }
      : { connected: false, label: conn ? "needs reconnect" : "connect it on Marketing" };

  return (
    <Page section="studio" active="create" crumbs={["Content Studio", "Marketing"]} title="Create">
      <Flash searchParams={await searchParams} />
      {!lib.meetsMinimum && (
        <div className="alert warn">Add more photos before making videos: {lib.eligibleCount} of 6 usable photos, {lib.areaCount} of 4 areas. <Link href="/onboarding">Open the photo library</Link></div>
      )}

      <div className="split">
        <CreateForm photos={photos} disabled={!lib.meetsMinimum} instagram={instagram} />

        <div>
          <section className="card" id="how" aria-labelledby="how-title">
            <h3 id="how-title" className="panel-title">How it works</h3>
            <div className="how">
              <div className="how-item">
                <span className="how-icon orange"><Icon name="bolt" /></span>
                <div><strong>Automatic</strong><p>Acknowledge the heads-up and we generate the video and post it for you. You will land on your results page.</p></div>
              </div>
              <div className="how-item">
                <span className="how-icon blue"><Icon name="pencil" /></span>
                <div><strong>Manual</strong><p>Skip the acknowledgement to review each shot, edit the voiceover, then approve.</p></div>
              </div>
              <div className="how-item">
                <span className="how-icon green"><Icon name="chart" /></span>
                <div><strong>Track results</strong><p>See your post and its status on every platform you published to.</p></div>
              </div>
            </div>
          </section>

          <section className="card stack" id="ideas" aria-labelledby="ideas-title">
            <h3 id="ideas-title">Need an idea?</h3>
            <p className="muted small">Three ideas built from your profile, promotions, and photos. Picking one opens an editable brief.</p>
            <form action={suggestIdeasAction}><Submit className="block"><Icon name="sparkle" size="sm" /> Suggest ideas</Submit></form>
          </section>

          {notes.length > 0 && (
            <section className="card" aria-labelledby="notes-title">
              <h3 id="notes-title">Notifications</h3>
              <ul className="small">
                {notes.map((n) => <li key={n.id}><span className="muted">{fmtDate(n.created_at)}:</span> {n.link ? <a href={n.link}>{n.message}</a> : n.message}</li>)}
              </ul>
            </section>
          )}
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
                  <form action={pickIdeaAction}><input type="hidden" name="concept_id" value={c.id} /><Submit className="primary block">Use this idea</Submit></form>
                )}
              </div>
            ))}
          </div>
        </>
      )}
    </Page>
  );
}
