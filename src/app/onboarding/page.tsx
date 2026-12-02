import Link from "next/link";
import { BulkPhotoBar } from "@/components/BulkPhotoBar";
import { Flash } from "@/components/Flash";
import { UploadPhotos } from "@/components/UploadPhotos";
import { Submit } from "@/components/Submit";
import { photoEligibility } from "@/lib/core/automation-rules";
import { AREAS, LIMITS, REQUESTED_SHOTS } from "@/lib/core/vocab";
import { requireUser } from "@/lib/server/auth";
import { getAssets, getBusiness, getLibraryStatus } from "@/lib/server/repo";
import { thumbUrl } from "@/lib/server/views";
import { Page } from "@/components/Page";
import { Form } from "@/components/Form";

/** What is wrong with a photo, in plain words (null when it can be used). */
const PROBLEM: Record<string, string> = {
  disabled: "Turned off",
  "not tagged yet": "Still checking",
  "low resolution": "Too small",
  "unusable orientation": "Sideways",
  "shows a customer's face without consent": "Needs customer OK",
};
const SHORT: Record<string, string> = {
  storefront: "Outside",
  interior_wide: "Inside, wide",
  sign: "Your sign",
  workstation: "Where you work",
  products: "Your products",
  finished_work: "Finished work",
};

const areaName = (x: string) => SHORT[x] ?? x.charAt(0).toUpperCase() + x.slice(1).replace(/_/g, " ");

/** Photos: which ones are still needed, then every photo with a plain problem label. */
export default async function Photos({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const { businessId } = await requireUser();
  const [b, assets, lib] = await Promise.all([getBusiness(businessId), getAssets(businessId), getLibraryStatus(businessId)]);
  const disabledCount = assets.filter((a) => a.disabled).length;
  const missing = REQUESTED_SHOTS.filter((s) => !lib.areas.includes(s.area));
  const firstIn = (area: string) => assets.find((a) => a.area === area && photoEligibility(a).eligible);

  return (
    <Page title="Your photos" intro="Every video is made from your real photos. Rample only brings to life what is already in them.">
      <Flash searchParams={await searchParams} />
      {!b.name && <div className="alert info">Also fill in <Link href="/profile">My business</Link> (your name, what you sell, prices). Videos only say what is written there.</div>}

      <section className="card">
        <div className="row spread">
          <h2 style={{ margin: 0 }}>{missing.length === 0 ? "You have every kind of photo Rample asks for" : `Rample still needs ${missing.length} kind${missing.length === 1 ? "" : "s"} of photo`}</h2>
          <span className={lib.meetsMinimum ? "badge good" : "badge warn"}>{lib.meetsMinimum ? "Ready for videos" : `${lib.eligibleCount} of ${LIMITS.libraryMinPhotos} photos`}</span>
        </div>
        <p className="muted" style={{ margin: "6px 0 16px" }}>
          {lib.meetsMinimum ? "More photos means more variety in your videos." : `You need at least ${LIMITS.libraryMinPhotos} usable photos from ${LIMITS.libraryMinAreas} different spots before making videos.`}
        </p>
        <div className="need-grid">
          {REQUESTED_SHOTS.map((s) => {
            const a = firstIn(s.area);
            return a ? (
              <div key={s.area} className="need">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={thumbUrl(a.thumb_path)} alt="" />
                <span className="need-label">✓ {SHORT[s.area] ?? s.label}</span>
              </div>
            ) : (
              <div key={s.area} className="need missing">+ {s.label}</div>
            );
          })}
        </div>
      </section>

      <UploadPhotos minShortSide={LIMITS.minPhotoShortSide} />

      <h2>All photos ({assets.length}{disabledCount ? `, ${disabledCount} turned off` : ""})</h2>
      {assets.length > 0 && <BulkPhotoBar formId="bulk-photos" action="bulkAssetsAction" total={assets.length} />}
      <div className="photo-grid">
        {assets.map((a) => {
          const e = photoEligibility(a);
          const problem = e.eligible ? null : PROBLEM[e.reason ?? ""] ?? e.reason;
          return (
            <div key={a.id} className={a.disabled ? "photo-tile is-disabled" : "photo-tile"}>
              <label className="photo-select" title="Select this photo">
                <input type="checkbox" name="ids" value={a.id} form="bulk-photos" aria-label={`Select ${a.subject || "photo"}`} />
              </label>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={thumbUrl(a.thumb_path)} alt={a.subject} />
              {problem && <span className="problem">{problem}</span>}
              <details>
                <summary>{a.tag_status === "tagged" && a.area ? areaName(a.area) : "Photo"} · change</summary>
                <div className="stack" style={{ marginTop: 8 }}>
                  {a.subject && <div className="small muted">Rample sees: {a.subject}</div>}
                  {a.quality_issues.length > 0 && <div className="small muted">Notes: {a.quality_issues.join(", ").replace(/_/g, " ")}</div>}
                  <Form action="updateAssetAction" className="stack">
                    <input type="hidden" name="id" value={a.id} />
                    <label className="small" htmlFor={`area-${a.id}`}>What it shows</label>
                    <select id={`area-${a.id}`} name="area" defaultValue={a.area ?? ""}>
                      {AREAS.map((x) => <option key={x} value={x}>{areaName(x)}</option>)}
                    </select>
                    <label className="row small"><input type="checkbox" name="customer_face" defaultChecked={a.customer_face} /> Shows a customer’s face</label>
                    <label className="row small"><input type="checkbox" name="consent" defaultChecked={a.consent} /> The customer said yes</label>
                    <div><Submit>Save</Submit></div>
                  </Form>
                  <div className="row">
                    {a.tag_status === "failed" && <Form action="retagAssetAction"><input type="hidden" name="id" value={a.id} /><Submit>Check again</Submit></Form>}
                    <Form action="deleteAssetAction"><input type="hidden" name="id" value={a.id} /><Submit className="danger" confirm="Delete this photo?">Delete</Submit></Form>
                  </div>
                </div>
              </details>
            </div>
          );
        })}
      </div>
    </Page>
  );
}
