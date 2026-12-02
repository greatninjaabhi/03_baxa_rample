"use client";
// Uploads the owner's own track in small pieces (each request stays under the
// host's body limit), with a progress bar. The server joins the pieces and
// converts the audio to a standard MP3.
import { useRouter } from "next/navigation";
import { useState } from "react";
import { MOODS, MOOD_LABEL } from "@/lib/core/music";
import { currentHref, runAction } from "@/lib/client/run-action";
import { ProgressBar, Spinner } from "./Progress";

const CHUNK = 3 * 1024 * 1024;
const MAX = 40 * 1024 * 1024;

export function UploadMusic({ back }: { back: "/profile#music" | "/marketing#music" }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [pct, setPct] = useState<number | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    const file = data.get("file");
    setError(null);
    if (!(file instanceof File) || !file.size) return setError("Choose a music file.");
    if (file.size > MAX) return setError("That file is too large (40 MB at most).");
    if (!data.get("rights")) return setError("Confirm you have the right to use this music.");
    setBusy(true);
    const from = currentHref();
    const uploadId = crypto.randomUUID();
    const parts = Math.ceil(file.size / CHUNK);
    try {
      for (let i = 0; i < parts; i++) {
        setStatus(`Uploading… ${Math.round((i / parts) * 100)}%`);
        setPct(Math.round((i / (parts + 1)) * 100));
        const piece = new FormData();
        piece.set("upload_id", uploadId);
        piece.set("index", String(i));
        piece.set("chunk", file.slice(i * CHUNK, (i + 1) * CHUNK), `${i}.part`);
        const r = await runAction("uploadMusicChunkAction", piece);
        if (r.error || !r.result?.ok) throw new Error(r.result?.message ?? r.error ?? "The upload stopped. Please try again.");
      }
      setStatus("Preparing your track…");
      setPct(Math.round((parts / (parts + 1)) * 100));
      const done = new FormData();
      done.set("upload_id", uploadId);
      done.set("parts", String(parts));
      done.set("back", back);
      for (const k of ["title", "mood", "rights", "use_for_all"]) if (data.get(k)) done.set(k, String(data.get(k)));
      const r = await runAction("finishMusicUploadAction", done);
      if (r.error) throw new Error(r.error);
      setPct(100);
      form.reset();
      if (currentHref() === from && r.location) router.push(r.location, { scroll: false });
      else router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
      setStatus(null);
      setPct(null);
    }
  }

  return (
    <form onSubmit={onSubmit} className="stack upload-music">
      <h4 style={{ margin: 0 }}>Add your own song</h4>
      <p className="small muted" style={{ margin: 0 }}>MP3, M4A or WAV, up to 40 MB. Only the first 3 minutes are kept. Use music you own or have a license for.</p>
      <fieldset disabled={busy} className="stack plain">
        <input type="file" name="file" accept="audio/*,.mp3,.m4a,.wav,.aac,.ogg" required aria-label="Music file" />
        <div className="row" style={{ gap: 12, flexWrap: "wrap" }}>
          <label className="field" style={{ flex: "1 1 220px" }}>
            <span>Name</span>
            <input name="title" type="text" maxLength={80} placeholder="For example: Shop theme song" />
          </label>
          <label className="field" style={{ flex: "0 1 200px" }}>
            <span>Mood (optional)</span>
            <select name="mood" defaultValue="">
              <option value="">Not sure</option>
              {MOODS.map((m) => <option key={m} value={m}>{MOOD_LABEL[m]}</option>)}
            </select>
          </label>
        </div>
        <label className="row"><input type="checkbox" name="rights" /> I own this music or have the right to use it in my videos.</label>
        <label className="row"><input type="checkbox" name="use_for_all" /> Play this song in every new video</label>
        <div><button type="submit" className="primary" data-loading={busy ? "" : undefined}>{busy ? "Uploading…" : "Upload song"}</button></div>
      </fieldset>
      {busy && (
        <div className="form-wait" role="status">
          <Spinner />
          <div className="grow"><strong>{status}</strong><ProgressBar value={pct} label="Uploading the song" /></div>
        </div>
      )}
      {error && <div className="alert error small" role="alert">{error}</div>}
    </form>
  );
}
