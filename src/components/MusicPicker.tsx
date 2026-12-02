"use client";
// The music picker: what plays (Rample picks, a chosen track, or none), the
// mood, the mix (volume, fades, softer under the voice), and a play button on
// every track. Used for the business default (My business, Auto-posting) and
// for one video (Advanced editor). It only fills hidden inputs; the enclosing
// <Form> saves them.
import { useEffect, useRef, useState } from "react";
import { MOODS, MOOD_HINT, MOOD_LABEL, VOLUMES, VOLUME_LABEL, type Mood, type MusicSettings, type Volume, type VideoMusic } from "@/lib/core/music";
import { Spinner } from "./Progress";

export interface PickerTrack {
  id: string;
  title: string;
  mood: Mood | null;
  group: "made" | "yours" | "starter" | "licensed";
  status: "ready" | "generating" | "failed";
  previewUrl: string | null;
  durationS: number | null;
  error?: string | null;
}

const GROUP_LABEL: Record<PickerTrack["group"], string> = {
  made: "Made for your videos with AI",
  yours: "Your music",
  licensed: "Licensed tracks",
  starter: "Rample starter tracks",
};

type BusinessProps = { scope: "business"; settings: MusicSettings };
type VideoProps = { scope: "video"; video: VideoMusic | null; settings: MusicSettings; planMood: Mood; composing: boolean; usedTitle: string | null };
type Props = (BusinessProps | VideoProps) & { tracks: PickerTrack[]; composeAvailable: boolean };

const fmt = (s: number | null) => (s ? `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}` : "");

/** One shared player for every play button on the page. */
function usePlayer() {
  const audio = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  const [loading, setLoading] = useState<string | null>(null);
  useEffect(() => () => audio.current?.pause(), []);
  function toggle(key: string, url: string | null) {
    if (!url) return;
    if (!audio.current) {
      audio.current = new Audio();
      audio.current.addEventListener("ended", () => setPlaying(null));
      audio.current.addEventListener("playing", () => setLoading(null));
      audio.current.addEventListener("waiting", () => setLoading((k) => k));
    }
    const a = audio.current;
    if (playing === key) {
      a.pause();
      setPlaying(null);
      return;
    }
    a.pause();
    a.src = url;
    a.currentTime = 0;
    setLoading(key);
    setPlaying(key);
    a.play().catch(() => {
      setPlaying(null);
      setLoading(null);
    });
  }
  return { playing, loading, toggle };
}

function PlayButton({ id, url, player, label }: { id: string; url: string | null; player: ReturnType<typeof usePlayer>; label: string }) {
  const on = player.playing === id;
  return (
    <button type="button" className={`play-btn${on ? " on" : ""}`} onClick={() => player.toggle(id, url)} disabled={!url} aria-label={on ? `Stop ${label}` : `Play ${label}`} title={on ? "Stop" : "Listen"}>
      {player.loading === id ? <Spinner size={16} /> : on ? "■" : "▶"}
    </button>
  );
}

export function MusicPicker(props: Props) {
  const { tracks, composeAvailable } = props;
  const player = usePlayer();
  const s = props.settings;
  const v = props.scope === "video" ? props.video : null;

  // What plays.
  const [mode, setMode] = useState<string>(props.scope === "business" ? s.mode : v ? v.mode : "default");
  const [mood, setMood] = useState<string>(props.scope === "business" ? s.mood : (v?.mood ?? ""));
  const [trackId, setTrackId] = useState<string>(props.scope === "business" ? (s.track_id ?? "") : (v?.track_id ?? ""));
  const [ai, setAi] = useState<boolean>(s.ai);
  // The mix.
  const [volume, setVolume] = useState<Volume>(v?.volume ?? s.volume);
  const [fadeIn, setFadeIn] = useState<boolean>(v?.fade_in ?? s.fade_in);
  const [fadeOut, setFadeOut] = useState<boolean>(v?.fade_out ?? s.fade_out);
  const [duck, setDuck] = useState<boolean>(v?.duck ?? s.duck);

  const picksTrack = mode === "my_track" || mode === "track";
  const picksMood = mode === "rample" || mode === "auto";
  const off = mode === "none";
  const sampleFor = (m: Mood) => tracks.find((t) => t.group === "starter" && t.mood === m)?.previewUrl ?? null;
  const chosen = tracks.find((t) => t.id === trackId) ?? null;

  const modes: { value: string; title: string; sub: string }[] =
    props.scope === "business"
      ? [
          { value: "rample", title: "Rample picks", sub: "Music that fits each video" },
          { value: "my_track", title: "Always my track", sub: "The same song in every video" },
          { value: "none", title: "No music", sub: "Voice only" },
        ]
      : [
          { value: "default", title: "My usual setting", sub: describeDefault(s, tracks) },
          { value: "auto", title: "Rample picks", sub: "Choose a mood below" },
          { value: "track", title: "A track I choose", sub: "Pick from the list below" },
          { value: "none", title: "No music", sub: "Voice only" },
        ];

  const groups = (["made", "yours", "licensed", "starter"] as const)
    .map((g) => ({ g, list: tracks.filter((t) => t.group === g && (t.status !== "failed" || g === "made")) }))
    .filter((x) => x.list.length);

  return (
    <div className="music-picker stack">
      {/* Hidden fields the form saves. */}
      <input type="hidden" name="music_mode" value={mode} />
      <input type="hidden" name="music_mood" value={picksMood ? mood : ""} />
      <input type="hidden" name="music_track_id" value={picksTrack ? trackId : ""} />
      <input type="hidden" name="music_volume" value={volume} />
      <input type="hidden" name="music_fields" value="1" />
      {fadeIn && <input type="hidden" name="music_fade_in" value="on" />}
      {fadeOut && <input type="hidden" name="music_fade_out" value="on" />}
      {duck && <input type="hidden" name="music_duck" value="on" />}
      {props.scope === "video" && <input type="hidden" name="compose_mood" value={mood || props.planMood} />}
      {props.scope === "business" && <input type="hidden" name="music_ai_field" value="1" />}
      {props.scope === "business" && ai && <input type="hidden" name="music_ai" value="on" />}

      <section className="dz">
        <h4>What plays</h4>
        <div className="look-grid">
          {modes.map((m) => (
            <button type="button" key={m.value} className={`look-card${mode === m.value ? " on" : ""}`} aria-pressed={mode === m.value} onClick={() => setMode(m.value)}>
              <strong>{m.title}</strong>
              <span className="small muted">{m.sub}</span>
            </button>
          ))}
        </div>
      </section>

      {picksMood && (
        <section className="dz">
          <h4>Mood</h4>
          <div className="mood-grid">
            {props.scope === "business" && (
              <button type="button" className={`mood-card${mood === "auto" ? " on" : ""}`} aria-pressed={mood === "auto"} onClick={() => setMood("auto")}>
                <strong>Let Rample decide</strong>
                <span className="small muted">Fits each video&apos;s idea</span>
              </button>
            )}
            {MOODS.map((m) => {
              const on = mood === m || (props.scope === "video" && !mood && props.planMood === m);
              return (
                <div key={m} className={`mood-card${on ? " on" : ""}`}>
                  <button type="button" className="mood-pick" aria-pressed={on} onClick={() => setMood(m)}>
                    <strong>{MOOD_LABEL[m]}</strong>
                    <span className="small muted">{MOOD_HINT[m]}</span>
                  </button>
                  <PlayButton id={`mood-${m}`} url={sampleFor(m)} player={player} label={`${MOOD_LABEL[m]} sample`} />
                </div>
              );
            })}
          </div>
          {props.scope === "business" ? (
            <label className={`opt toggle-opt${composeAvailable ? "" : " disabled"}`}>
              <input type="checkbox" checked={ai && composeAvailable} disabled={!composeAvailable} onChange={(e) => setAi(e.target.checked)} />
              <span>
                <strong>Make a new track for every video with AI</strong>
                <span className="small muted">
                  {composeAvailable
                    ? " Each video gets its own song, made to its exact length (about $0.01 each). If it isn't ready in time, a library track is used."
                    : " Needs the Pika API key. Until then, Rample uses its music library."}
                </span>
              </span>
            </label>
          ) : (
            <ComposeBox composeAvailable={composeAvailable} composing={props.composing} />
          )}
        </section>
      )}

      {picksTrack && (
        <section className="dz">
          <h4>Pick a track</h4>
          {props.scope === "video" && <ComposeBox composeAvailable={composeAvailable} composing={props.composing} />}
          {groups.map(({ g, list }) => (
            <div key={g} className="track-group">
              <div className="small muted track-group-title">{GROUP_LABEL[g]}</div>
              <div className="track-list" role="radiogroup" aria-label={GROUP_LABEL[g]}>
                {list.map((t) => (
                  <div key={t.id} className={`track-row${trackId === t.id ? " on" : ""}${t.status !== "ready" ? " busy" : ""}`}>
                    <PlayButton id={t.id} url={t.status === "ready" ? t.previewUrl : null} player={player} label={t.title} />
                    <label className="track-main">
                      <input type="radio" name="music_track_choice" checked={trackId === t.id} disabled={t.status !== "ready"} onChange={() => setTrackId(t.id)} />
                      <span>
                        <strong>{t.title}</strong>
                        <span className="small muted">
                          {t.status === "generating" ? <span className="inline-wait"><Spinner size={12} /> Being made…</span>
                            : t.status === "failed" ? (t.error ?? "Could not be made")
                            : [t.mood ? MOOD_LABEL[t.mood] : null, fmt(t.durationS)].filter(Boolean).join(" · ")}
                        </span>
                      </span>
                    </label>
                  </div>
                ))}
              </div>
            </div>
          ))}
          {picksTrack && !chosen && <p className="small warn-note">Pick a track above.</p>}
        </section>
      )}

      {!off && (
        <section className="dz">
          <h4>How it sounds</h4>
          <div className="row" style={{ alignItems: "center", gap: 12 }}>
            <span>Volume</span>
            <div className="pills" role="radiogroup" aria-label="Music volume">
              {VOLUMES.map((x) => (
                <button type="button" key={x} className={`pill${volume === x ? " on" : ""}`} aria-pressed={volume === x} onClick={() => setVolume(x)}>{VOLUME_LABEL[x]}</button>
              ))}
            </div>
          </div>
          <label className="opt toggle-opt"><input type="checkbox" checked={duck} onChange={(e) => setDuck(e.target.checked)} /> <span><strong>Softer while someone is talking</strong> <span className="small muted">so the voiceover is easy to hear</span></span></label>
          <label className="opt toggle-opt"><input type="checkbox" checked={fadeIn} onChange={(e) => setFadeIn(e.target.checked)} /> <span><strong>Fade in at the start</strong></span></label>
          <label className="opt toggle-opt"><input type="checkbox" checked={fadeOut} onChange={(e) => setFadeOut(e.target.checked)} /> <span><strong>Fade out at the end</strong></span></label>
        </section>
      )}

      {props.scope === "video" && props.usedTitle && <p className="small muted">Playing now: {props.usedTitle}</p>}
    </div>
  );
}

function describeDefault(s: MusicSettings, tracks: PickerTrack[]): string {
  if (s.mode === "none") return "No music";
  if (s.mode === "my_track") return `Your track: ${tracks.find((t) => t.id === s.track_id)?.title ?? "chosen in My business"}`;
  return s.mood === "auto" ? "Rample picks for each video" : `Rample picks ${MOOD_LABEL[s.mood].toLowerCase()} music`;
}

/** "Make a new track for this video": a submit button with its own op, so it composes instead of saving. */
function ComposeBox({ composeAvailable, composing }: { composeAvailable: boolean; composing: boolean }) {
  if (composing)
    return (
      <div className="form-wait" role="status">
        <Spinner />
        <div className="grow"><strong>Making a new track for this video…</strong> It takes a minute or two. The video updates on its own when it&apos;s ready.</div>
      </div>
    );
  if (!composeAvailable) return <p className="small muted">Making a brand-new song needs the Pika API key. You can still pick any track from the library.</p>;
  return (
    <div className="row compose-row">
      <button type="submit" name="op" value="compose" className="outline">✨ Make a new track for this video</button>
      <span className="small muted">A new song in the chosen mood, made to fit this video (about $0.01). No scene is re-made.</span>
    </div>
  );
}
