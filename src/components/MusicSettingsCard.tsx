// The business's music, shown on My business and on Auto-posting: what plays in
// every new video (automatic ones included), the owner's own songs, and uploads.
import { Form } from "./Form";
import { Submit } from "./Submit";
import { MusicPicker } from "./MusicPicker";
import { UploadMusic } from "./UploadMusic";
import { AutoRefresh } from "./AutoRefresh";
import { businessMusic, composeAvailable, listTracks } from "@/lib/server/music";
import { MOOD_LABEL } from "@/lib/core/music";

export async function MusicSettingsCard({ businessId, back, title = "Music for your videos", intro }: { businessId: string; back: "/profile#music" | "/marketing#music"; title?: string; intro?: string }) {
  const [settings, tracks] = await Promise.all([businessMusic(businessId), listTracks(businessId)]);
  const yours = tracks.filter((t) => t.group === "yours");
  const composing = tracks.some((t) => t.status === "generating");
  return (
    <section className="card stack" id="music">
      <AutoRefresh active={composing} ms={6000} />
      <h3 style={{ margin: 0 }}>{title}</h3>
      <p className="small muted" style={{ margin: 0 }}>
        {intro ?? "Pick what plays under your videos. This is used for every new video, including the ones Rample makes and posts for you. You can still change the music of any one video in its Advanced editor."}
      </p>
      <Form action="saveMusicSettingsAction" className="stack">
        <input type="hidden" name="back" value={back} />
        <MusicPicker scope="business" settings={settings} tracks={tracks} composeAvailable={composeAvailable()} />
        <div className="row"><Submit className="primary lg">Save music</Submit></div>
      </Form>

      <div className="stack your-music">
        <h4 style={{ margin: 0 }}>Your songs</h4>
        {yours.length === 0 ? (
          <p className="small muted" style={{ margin: 0 }}>No songs yet. Add one below to use it in your videos.</p>
        ) : (
          <ul className="plain-list">
            {yours.map((t) => (
              <li key={t.id} className="row spread">
                <span><strong>{t.title}</strong> <span className="small muted">{[t.mood ? MOOD_LABEL[t.mood] : null, t.durationS ? `${Math.round(t.durationS)}s` : null, settings.mode === "my_track" && settings.track_id === t.id ? "plays in every new video" : null].filter(Boolean).join(" · ")}</span></span>
                <Form action="deleteMusicTrackAction">
                  <input type="hidden" name="track_id" value={t.id} />
                  <input type="hidden" name="back" value={back} />
                  <Submit className="ghost sm" confirm={`Remove “${t.title}”? Videos already made keep their sound.`}>Remove</Submit>
                </Form>
              </li>
            ))}
          </ul>
        )}
        <UploadMusic back={back} />
      </div>
    </section>
  );
}
