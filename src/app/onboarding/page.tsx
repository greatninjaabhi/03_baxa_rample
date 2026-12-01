import Link from "next/link";
import { bulkAssetsAction, deleteAssetAction, retagAssetAction, updateAssetAction } from "../actions";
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

export default async function Onboarding({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const { businessId } = await requireUser();
  const [b, assets, lib] = await Promise.all([getBusiness(businessId), getAssets(businessId), getLibraryStatus(businessId)]);
  const disabledCount = assets.filter((a) => a.disabled).length;
  return (
    <Page section="library" active="photos" crumbs={["Library"]} title="Photo library">
      <p className="muted">Every video is set in your real space. Upload photos of your business; Rample tags each one and animates only what is already there.</p>
      <Flash searchParams={await searchParams} />
      {!b.name && <div className="alert warn">Start by filling in your <Link href="/profile">business profile</Link> (name, type, services, prices). Videos only state facts from your profile and promotions.</div>}

      <div className="card">
        <h3>Library status</h3>
        <p>
          <span className={lib.meetsMinimum ? "badge good" : "badge warn"}>{lib.meetsMinimum ? "Ready for videos" : "Not ready yet"}</span>{" "}
          {lib.eligibleCount} usable photos across {lib.areaCount} areas. You need at least {LIMITS.libraryMinPhotos} photos covering {LIMITS.libraryMinAreas} different areas.
        </p>
        <h3>Shots we ask for</h3>
        <ul>
          {REQUESTED_SHOTS.map((s) => (
            <li key={s.area}>
              {lib.areas.includes(s.area) ? "✓" : "○"} {s.label} {!lib.areas.includes(s.area) && <span className="badge warn">missing</span>}
            </li>
          ))}
        </ul>
      </div>

      <UploadPhotos minShortSide={LIMITS.minPhotoShortSide} />

      <h2>Your photos ({assets.length}{disabledCount ? `, ${disabledCount} disabled` : ""})</h2>
      <BulkPhotoBar formId="bulk-photos" action={bulkAssetsAction} total={assets.length} />
      <div className="grid">
        {assets.map((a) => {
          const e = photoEligibility(a);
          return (
            <div key={a.id} className={a.disabled ? "card photo-card is-disabled" : "card photo-card"} style={{ margin: 0 }}>
              <label className="photo-select" title="Select this photo">
                <input type="checkbox" name="ids" value={a.id} form="bulk-photos" aria-label={`Select ${a.subject || "photo"}`} />
              </label>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={thumbUrl(a.thumb_path)} alt={a.subject} style={{ width: "100%", aspectRatio: "9/16", objectFit: "cover", borderRadius: 8 }} />
              <div className="small" style={{ marginTop: 6 }}>
                <span className={e.eligible ? "badge good" : a.disabled ? "badge" : "badge bad"}>{e.eligible ? "Usable" : a.disabled ? "Disabled" : e.reason}</span>{" "}
                {a.tag_status === "tagged" && <span className="badge">{a.area?.replace(/_/g, " ")}</span>}
                <div className="muted">{a.subject} · {a.width}x{a.height} · {a.angle?.replace(/_/g, " ")}</div>
                <div className="muted">Animation: {a.animation_suitability}{a.motion_tags.length ? ` · ${a.motion_tags.join(", ").replace(/_/g, " ")}` : ""}</div>
                {a.quality_issues.length > 0 && <div className="muted">Issues: {a.quality_issues.join(", ").replace(/_/g, " ")}</div>}
              </div>
              <details style={{ marginTop: 6 }}>
                <summary className="small">Edit</summary>
                <form action={updateAssetAction} className="stack" style={{ marginTop: 6 }}>
                  <input type="hidden" name="id" value={a.id} />
                  <select name="area" defaultValue={a.area ?? ""}>
                    {AREAS.map((x) => <option key={x} value={x}>{x.replace(/_/g, " ")}</option>)}
                  </select>
                  <label className="row small"><input type="checkbox" name="customer_face" defaultChecked={a.customer_face} /> Shows a customer&apos;s face</label>
                  <label className="row small"><input type="checkbox" name="consent" defaultChecked={a.consent} /> Customer consented</label>
                  <Submit>Save</Submit>
                </form>
                <div className="row" style={{ marginTop: 6 }}>
                  {a.tag_status === "failed" && <form action={retagAssetAction}><input type="hidden" name="id" value={a.id} /><Submit>Retry tagging</Submit></form>}
                  <form action={deleteAssetAction}><input type="hidden" name="id" value={a.id} /><Submit className="danger" confirm="Delete this photo?">Delete</Submit></form>
                </div>
              </details>
            </div>
          );
        })}
      </div>
    </Page>
  );
}
