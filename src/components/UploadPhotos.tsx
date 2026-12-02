"use client";
// Uploads photos one at a time (each request stays under the host's 4.5 MB body limit)
// and shrinks very large JPEG/PNG/WebP files in the browser first. Formats the browser
// cannot decode (HEIC on most browsers) are sent as they are.
import { ProgressBar, Spinner } from "./Progress";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { currentHref, runAction } from "@/lib/client/run-action";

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
  const [done, setDone] = useState<{ n: number; of: number } | null>(null);
  const router = useRouter();

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    const files = data.getAll("photos").filter((x): x is File => x instanceof File && x.size > 0).slice(0, 20);
    if (!files.length) return setStatus("Choose at least one photo.");
    setBusy(true);
    const from = currentHref();
    let added = 0;
    const failed: string[] = [];
    for (const [i, file] of files.entries()) {
      setStatus(`Uploading and tagging photo ${i + 1} of ${files.length}…`);
      setDone({ n: i, of: files.length });
      const { blob, name } = await shrink(file);
      const one = new FormData();
      one.set("photo", blob, name);
      one.set("name", name);
      for (const k of ["rights", "customer_face", "consent"]) if (data.get(k)) one.set(k, "on");
      // runAction is a plain fetch, so the rest of the site stays usable while photos upload and tag.
      const r = await runAction("uploadOnePhotoAction", one);
      if (r.result?.ok) added++;
      else failed.push(r.result?.message ?? `${file.name}: ${r.error ?? "the upload did not finish (it may be too large)."}`);
    }
    const done = new FormData();
    done.set("added", String(added));
    for (const f of failed) done.append("failed", f);
    const r = await runAction("finishUploadAction", done);
    setBusy(false);
    setStatus(null);
    setDone(null);
    form.reset();
    if (currentHref() === from) router.push(r.location ?? "/onboarding");
    else router.refresh();
  }

  return (
    <form onSubmit={onSubmit} className="card stack">
      <h3 style={{ margin: 0 }}>Add photos</h3>
      <p className="small muted" style={{ margin: 0 }}>Hold your phone upright (tall), with the lights on. You can pick up to 20 photos at once.</p>
      <input type="file" name="photos" accept="image/jpeg,image/png,image/webp,image/heic" multiple required disabled={busy} />
      <label className="row"><input type="checkbox" name="rights" required disabled={busy} /> I have the right to use these photos for marketing.</label>
      <label className="row"><input type="checkbox" name="customer_face" disabled={busy} /> These photos show a customer&apos;s face.</label>
      <label className="row"><input type="checkbox" name="consent" disabled={busy} /> The customer shown has consented to marketing use.</label>
      <p className="small muted">Photos showing a customer&apos;s face are never used in a video unless consent is marked. Photos that are too small (under {minShortSide} pixels on the short side) are kept out of videos.</p>
      {status && <p className="small inline-wait" role="status">{busy && <Spinner size={16} />}{status}</p>}
      {busy && done && <ProgressBar value={Math.round(((done.n + 0.5) / done.of) * 100)} label="Uploading photos" />}
      <div><button type="submit" className="primary lg" disabled={busy} data-loading={busy ? "" : undefined}>{busy ? "Uploading…" : "Upload photos"}</button></div>
    </form>
  );
}
