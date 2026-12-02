import Link from "next/link";
import { Flash } from "@/components/Flash";
import { Form } from "@/components/Form";
import { Icon } from "@/components/Icon";
import { IdeaChips } from "@/components/IdeaChips";
import { Page } from "@/components/Page";
import { Submit } from "@/components/Submit";
import { requireUser } from "@/lib/server/auth";
import { config } from "@/lib/server/config";
import { q } from "@/lib/server/db";
import type { ConceptRow } from "@/lib/server/pipeline/concepts";
import { getAssets, getLibraryStatus, getPromotions, liveConnection } from "@/lib/server/repo";
import { photoEligibility } from "@/lib/core/automation-rules";
import { thumbUrl } from "@/lib/server/views";

export const maxDuration = 300;

/** Make a video: what to promote, and what happens when it is ready. */
export default async function CreatePage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const { businessId } = await requireUser();
  const [lib, assets, promos, conn] = await Promise.all([getLibraryStatus(businessId), getAssets(businessId), getPromotions(businessId), liveConnection(businessId)]);
  const batch = await q<ConceptRow>(
    `SELECT * FROM concepts WHERE business_id = $1 AND source = 'suggest' AND batch_id = (
       SELECT batch_id FROM concepts WHERE business_id = $1 AND source = 'suggest' ORDER BY created_at DESC LIMIT 1) ORDER BY created_at`,
    [businessId],
  );
  const ideas = batch.filter((c) => !c.picked);
  const assetMap = new Map(assets.map((a) => [a.id, a]));
  const usable = assets.filter((a) => photoEligibility(a).eligible).length;
  const describeFact = (f: string) => {
    const [kind, ...rest] = f.split(":");
    const v = rest.join(":");
    if (kind === "promotion") return `your deal "${promos.find((p) => p.id === v)?.offer_text ?? v}"`;
    if (kind === "service") return `your ${v} service`;
    if (kind === "profile") return `your ${v.replace(/_/g, " ")}`;
    return f;
  };
  const igName = conn?.status === "connected" ? `@${conn.username}` : config.socialMode === "mock" ? "your Instagram (demo connection)" : null;
  const off = !lib.meetsMinimum;

  return (
    <Page title="Make a new video" back={{ label: "Home", href: "/dashboard" }} intro="Two questions. Rample takes care of the rest.">
      <div className="center">
        <Flash searchParams={await searchParams} />
        {off && (
          <div className="alert warn">
            Rample needs a few more photos first: {lib.eligibleCount} of 6 usable photos, from {lib.areaCount} of 4 areas. <Link href="/onboarding">Add photos</Link>
          </div>
        )}

        <Form action="createVideoAction">
          <section className="card">
            <label className="q" htmlFor="prompt"><span className="stepnum">1</span>What do you want to promote?</label>
            <textarea id="prompt" name="prompt" maxLength={500} required disabled={off} style={{ fontSize: 18, minHeight: 110 }}
              placeholder={'For example: "$25 fades every Tuesday" or "Half-price pastries after 3pm"'} />
            {ideas.length > 0 && (
              <>
                <p className="small muted" style={{ margin: "14px 0 10px" }}>Not sure? Tap an idea:</p>
                <IdeaChips target="prompt" ideas={ideas.map((c) => c.hook_idea)} />
              </>
            )}
          </section>

          <section className="card">
            <div className="q"><span className="stepnum">2</span>When it’s ready…</div>
            <div className="opts">
              <label className="opt">
                <input type="radio" name="mode" value="watch" defaultChecked disabled={off} />
                <div><strong>Let me watch it first</strong><span className="muted">Rample makes it, then waits. You post it with one tap.</span></div>
              </label>
              <label className="opt">
                <input type="radio" name="mode" value="post" disabled={off} />
                <div><strong>Post it for me</strong><span className="muted">It goes to Instagram as soon as it passes its checks.</span></div>
              </label>
              <label className="opt">
                <input type="radio" name="mode" value="plan" disabled={off} />
                <div><strong>Show me the plan first</strong><span className="muted">Check and edit every scene and word. Nothing is made until you approve.</span></div>
              </label>
            </div>
          </section>

          <details className="more">
            <summary>More options <span className="muted">Video name</span></summary>
            <div className="more-body">
              <label htmlFor="title">Video name (optional)</label>
              <input id="title" name="title" type="text" maxLength={80} placeholder="Rample names it from your words if you leave this blank" disabled={off} />
            </div>
          </details>

          <div className="row spread" style={{ marginTop: 18 }}>
            <p className="small muted" style={{ margin: 0, maxWidth: 460 }}>
              Rample picks the best shots from your {usable} usable photos and only uses prices and details from <Link href="/profile">My business</Link>.
              {igName ? ` Posts go to ${igName}.` : " Instagram is not connected yet; connect it under Auto-posting before posting."}
            </p>
            <Submit className="primary xl">Make my video <Icon name="arrowRight" size="sm" /></Submit>
          </div>
        </Form>

        <section className="card stack" id="ideas" style={{ marginTop: 28 }}>
          <div className="row spread">
            <div>
              <h3>{ideas.length ? "Where these ideas come from" : "Need ideas?"}</h3>
              <p className="small muted" style={{ margin: 0 }}>Rample suggests three ideas from your business info, deals and photos.</p>
            </div>
            <Form action="suggestIdeasAction"><Submit><Icon name="sparkle" size="sm" /> {ideas.length ? "More ideas" : "Suggest ideas"}</Submit></Form>
          </div>
          {ideas.length > 0 && (
            <details>
              <summary className="small" style={{ cursor: "pointer" }}>See why each idea was picked (and start from one)</summary>
              <div className="grid" style={{ marginTop: 14 }}>
                {ideas.map((c) => (
                  <div key={c.id} className="card stack" style={{ margin: 0, background: "var(--surface-2)" }}>
                    <strong>{c.hook_idea}</strong>
                    <span className="small muted">{c.rationale}</span>
                    <span className="small">{c.facts_used.length ? `Uses ${c.facts_used.map(describeFact).join(", ")}` : "States no prices or dates"}</span>
                    <div className="thumbs">
                      {c.suggested_asset_ids.slice(0, 3).map((id) => assetMap.get(id) && (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img key={id} src={thumbUrl(assetMap.get(id)!.thumb_path)} alt="" />
                      ))}
                    </div>
                    <Form action="pickIdeaAction"><input type="hidden" name="concept_id" value={c.id} /><Submit className="block">Start from this idea (plan first)</Submit></Form>
                  </div>
                ))}
              </div>
            </details>
          )}
        </section>
      </div>
    </Page>
  );
}
