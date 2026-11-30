// Photo library onboarding (PRD Section 3.1; FR-1, FR-2, FR-3).
import fs from "node:fs";
import path from "node:path";
import { PhotoTagsSchema } from "../../core/schemas";
import { AREAS, LIMITS } from "../../core/vocab";
import { getAi } from "../ai";
import { withUsageScope } from "../usage";
import { audit } from "../audit";
import { json, maybe, newId, one, q, UserError } from "../db";
import { imageSize, makeDerivatives, tmpDir } from "../media/ffmpeg";
import { readFile, putFile, putLocalFile, removeFile } from "../storage";
import { businessContext } from "./context";
import type { Asset } from "../repo";

const ALLOWED = /\.(jpe?g|png|webp|heic|heif|gif|bmp|tiff?)$/i;

export async function uploadPhoto(input: {
  businessId: string;
  actor: string;
  filename: string;
  data: Buffer;
  rightsConfirmed: boolean;
  customerFace: boolean;
  consent: boolean;
}): Promise<Asset> {
  if (!input.rightsConfirmed) throw new UserError("Confirm you have the right to use this photo.");
  const safeName = path.basename(input.filename).replace(/[^a-zA-Z0-9._-]/g, "_") || "photo.jpg";
  if (!ALLOWED.test(safeName)) throw new UserError("Upload a common image format (JPEG, PNG, WebP, HEIC).");
  if (input.data.length > 40 * 1024 * 1024) throw new UserError("Photos must be under 40 MB.");
  const id = newId("asset_");
  const dir = tmpDir("rample-up-");
  try {
    const src = path.join(dir, safeName);
    fs.writeFileSync(src, input.data);
    let size: { width: number; height: number };
    try {
      size = await imageSize(src);
    } catch {
      throw new UserError("That file could not be read as an image.");
    }
    const d = await makeDerivatives(src, dir);
    const base = `businesses/${input.businessId}/assets/${id}`;
    const original = await putFile(`${base}/original${path.extname(safeName).toLowerCase()}`, input.data);
    const crop = await putLocalFile(`${base}/crop.jpg`, d.crop);
    const thumb = await putLocalFile(`${base}/thumb.jpg`, d.thumb);
    await putLocalFile(`${base}/tag.jpg`, d.tagJpeg);
    const ratio = size.width / size.height;
    const orientation = ratio > 1.05 ? "landscape" : ratio < 0.95 ? "portrait" : "square";
    const lowRes = Math.min(size.width, size.height) < LIMITS.minPhotoShortSide;
    const badOrientation = ratio > 2.4 || ratio < 0.3; // panoramas and slivers cannot fill 9:16
    await q(
      `INSERT INTO assets (id, business_id, original_path, crop_path, thumb_path, width, height, orientation, low_res, bad_orientation,
         rights_confirmed, customer_face, consent, subject)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [id, input.businessId, original, crop, thumb, size.width, size.height, orientation, lowRes, badOrientation, true, input.customerFace, input.consent, safeName],
    );
    await audit(input.actor, "asset.uploaded", "asset", id, { filename: safeName, lowRes, badOrientation });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  await tagAsset(id, safeName);
  // AM4-3: uploading photos makes a business whose run was skipped for the library due again at once.
  const { dueAgainIfOwnerFixable } = await import("./automation");
  await dueAgainIfOwnerFixable(input.businessId);
  return one<Asset>("SELECT * FROM assets WHERE id = $1", [id]);
}

/** Claude vision tags (FR-2). On failure the photo stays out of the library until re-tagged. */
export async function tagAsset(assetId: string, filename?: string): Promise<void> {
  const a = await one<Asset>("SELECT * FROM assets WHERE id = $1", [assetId]);
  try {
    const img = await readFile(a.crop_path.replace(/crop\.jpg$/, "tag.jpg")).catch(() => readFile(a.crop_path));
    const tags = PhotoTagsSchema.parse(
      await withUsageScope({ businessId: a.business_id }, async () => getAi().tagPhoto({ imageBase64: img.toString("base64"), mediaType: "image/jpeg", filename: filename ?? a.subject, business: await businessContext(a.business_id) })),
    );
    const issues = new Set(tags.quality_issues);
    if (a.low_res) issues.add("low_resolution");
    await q(
      `UPDATE assets SET area=$2, angle=$3, subject=$4, people_visible=$5, faces_visible=$6, text_visible=$7, quality_issues=$8,
         animation_suitability=$9, motion_tags=$10, tag_status='tagged' WHERE id=$1`,
      [assetId, tags.area, tags.angle, tags.subject, tags.people_visible, tags.faces_visible, tags.text_visible, json([...issues]), tags.animation_suitability, json(tags.motion_tags)],
    );
  } catch (e) {
    await q("UPDATE assets SET tag_status='failed' WHERE id=$1", [assetId]);
    await audit("system", "asset.tag_failed", "asset", assetId, { error: String(e) });
  }
}

/** Owners can correct tags and set the customer-face consent flag. */
export async function updateAssetTags(businessId: string, assetId: string, actor: string, patch: { area?: string; customerFace?: boolean; consent?: boolean }): Promise<void> {
  const a = await maybe<Asset>("SELECT * FROM assets WHERE id = $1 AND business_id = $2 AND deleted_at IS NULL", [assetId, businessId]);
  if (!a) throw new UserError("Photo not found.");
  if (patch.area && !(AREAS as readonly string[]).includes(patch.area)) throw new UserError("Unknown area.");
  await q("UPDATE assets SET area = COALESCE($2, area), customer_face = COALESCE($3, customer_face), consent = COALESCE($4, consent) WHERE id = $1", [
    assetId,
    patch.area ?? null,
    patch.customerFace ?? null,
    patch.consent ?? null,
  ]);
  await audit(actor, "asset.updated", "asset", assetId, patch);
}

/** Deletes the photo files and tombstones the record so past storyboards stay auditable. */
export async function deleteAsset(businessId: string, assetId: string, actor: string): Promise<void> {
  const a = await maybe<Asset>("SELECT * FROM assets WHERE id = $1 AND business_id = $2 AND deleted_at IS NULL", [assetId, businessId]);
  if (!a) throw new UserError("Photo not found.");
  const inFlight = await maybe(
    `SELECT 1 FROM scenes s JOIN storyboard_versions v ON v.id = s.storyboard_version_id JOIN projects p ON p.id = v.project_id
     WHERE s.background_asset_id = $1 AND p.deleted_at IS NULL AND v.state IN ('approved','rendering','in_review')`,
    [assetId],
  );
  if (inFlight) throw new UserError("This photo is in a video that is rendering or in review. Try again when it finishes.");
  for (const p of [a.original_path, a.crop_path, a.thumb_path, a.crop_path.replace(/crop\.jpg$/, "tag.jpg")]) await removeFile(p);
  await q("UPDATE assets SET deleted_at = now(), consent = false WHERE id = $1", [assetId]);
  await audit(actor, "asset.deleted", "asset", assetId);
}

export interface BulkResult {
  done: number;
  skipped: { id: string; reason: string }[];
}

async function ownedIds(businessId: string, ids: string[]): Promise<string[]> {
  const unique = [...new Set(ids.map((x) => x.trim()).filter(Boolean))].slice(0, 500);
  if (!unique.length) throw new UserError("Select at least one photo.");
  const rows = await q<{ id: string }>("SELECT id FROM assets WHERE business_id = $1 AND deleted_at IS NULL AND id = ANY($2::text[])", [businessId, unique]);
  return rows.map((r) => r.id);
}

/** Disables or re-enables many photos at once. A disabled photo is never used in new videos. */
export async function setAssetsDisabled(businessId: string, ids: string[], actor: string, disabled: boolean): Promise<BulkResult> {
  const owned = await ownedIds(businessId, ids);
  const rows = await q("UPDATE assets SET disabled = $3 WHERE business_id = $1 AND id = ANY($2::text[]) AND disabled <> $3 RETURNING id", [businessId, owned, disabled]);
  await audit(actor, disabled ? "assets.disabled" : "assets.enabled", "business", businessId, { ids: owned });
  if (!disabled && rows.length) {
    // Re-enabling photos can fix a run that was skipped for the photo library.
    const { dueAgainIfOwnerFixable } = await import("./automation");
    await dueAgainIfOwnerFixable(businessId);
  }
  return { done: rows.length, skipped: [] };
}

/** Deletes many photos; any photo in a video that is rendering or in review is skipped with the reason. */
export async function deleteAssets(businessId: string, ids: string[], actor: string): Promise<BulkResult> {
  const owned = await ownedIds(businessId, ids);
  const result: BulkResult = { done: 0, skipped: [] };
  for (const id of owned) {
    try {
      await deleteAsset(businessId, id, actor);
      result.done++;
    } catch (e) {
      result.skipped.push({ id, reason: e instanceof Error ? e.message : String(e) });
    }
  }
  return result;
}
