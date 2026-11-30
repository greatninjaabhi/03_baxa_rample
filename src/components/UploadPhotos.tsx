"use client";
// Uploads photos one at a time (each request stays under the host's 4.5 MB body limit)
// and shrinks very large JPEG/PNG/WebP files in the browser first. Formats the browser
// cannot decode (HEIC on most browsers) are sent as they are.
import { useState } from "react";
import { finishUploadAction, uploadOnePhotoAction } from "@/app/actions";

const MAX_BYTES = 3.8 * 1024 * 1024;
const MAX_SIDE = 3000;

async function shrink(file: File): Promise<{ blob: Blob; name: string }> {
  if (file.size <= MAX_BYTES || !/^image\/(jpeg|png|webp)$/.test(file.type)) return { blob: file, name: file.name };
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    canvas.getContext("2d")!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    for (const quality of [0.9, 0.8, 0.7]) {
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", quality));
      if (blob && blob.size <= MAX_BYTES) return { blob, name: file.name.replace(/\.[a-z0-9]+$/i, "") + ".jpg" };
    }
  } catch {
    // fall through and send the original
  }
  return { blob: file, name: file.name };
}

export function UploadPhotos({ minShortSide }: { minShortSide: number }) {
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    const files = data.getAll("photos").filter((x): x is File => x instanceof File && x.size > 0).slice(0, 20);
    if (!files.length) return setStatus("Choose at least one photo.");
    setBusy(true);
    let added = 0;
    const failed: string[] = [];
    for (const [i, file] of files.entries()) {
      setStatus(`Uploading and tagging photo ${i + 1} of ${files.length}…`);
      const { blob, name } = await shrink(file);
      const one = new FormData();
      one.set("photo", blob, name);
      one.set("name", name);
      for (const k of ["rights", "customer_face", "consent"]) if (data.get(k)) one.set(k, "on");
      try {
        const r = await uploadOnePhotoAction(one);
        if (r.ok) added++;
        else failed.push(r.message);
      } catch {
        failed.push(`${file.name}: the upload did not finish (it may be too large).`);
      }
    }
    await finishUploadAction(added, failed);
  }

  return (
    <form onSubmit={onSubmit} className="card stack">
      <h3>Add photos</h3>
      <input type="file" name="photos" accept="image/jpeg,image/png,image/webp,image/heic" multiple required disabled={busy} />
      <label className="row"><input type="checkbox" name="rights" required disabled={busy} /> I have the right to use these photos for marketing.</label>
      <label className="row"><input type="checkbox" name="customer_face" disabled={busy} /> These photos show a customer&apos;s face.</label>
      <label className="row"><input type="checkbox" name="consent" disabled={busy} /> The customer shown has consented to marketing use.</label>
      <p className="small muted">Photos showing a customer&apos;s face are never used in a video unless consent is marked. Low-resolution photos (short side under {minShortSide}px) are kept out of videos.</p>
      {status && <p className="small" role="status">{status}</p>}
      <button type="submit" className="primary" disabled={busy}>{busy ? "Working…" : "Upload and tag"}</button>
    </form>
  );
}
