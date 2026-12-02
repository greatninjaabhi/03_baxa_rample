"use client";
// Who reads this video and how it sounds: the voice, its mood and its pace,
// with a play button that plays a short sample of the voice in that mood.
// Only fills hidden inputs; the enclosing <Form> saves them.
import { useEffect, useRef, useState } from "react";
import { Spinner } from "./Progress";

export interface VoiceOption {
  id: string;
  name: string;
  description: string;
}
export interface MoodOption {
  id: string;
  label: string;
  hint: string;
}

export function VoicePicker({
  voices, moods, usual, initial, samples,
}: {
  voices: VoiceOption[];
  moods: MoodOption[];
  /** The business voice, used when this video follows it. */
  usual: { voice_id: string; style: string; speed: number };
  /** This video's own choice, or null to follow the business voice. */
  initial: { voice_id: string | null; style: string | null; speed: number | null } | null;
  /** Samples play only when the natural voices are connected. */
  samples: boolean;
}) {
  const [own, setOwn] = useState(Boolean(initial));
  const [voiceId, setVoiceId] = useState(initial?.voice_id ?? usual.voice_id);
  const [style, setStyle] = useState(initial?.style ?? usual.style);
  const [speed, setSpeed] = useState(initial?.speed ?? usual.speed);
  const [playing, setPlaying] = useState<string | null>(null);
  const [loading, setLoading] = useState<string | null>(null);
  const audio = useRef<HTMLAudioElement | null>(null);
  useEffect(() => () => audio.current?.pause(), []);

  const nameOf = (id: string) => voices.find((v) => v.id === id)?.name ?? "Your voice";
  const moodOf = (id: string) => moods.find((m) => m.id === id)?.label ?? id;
  const speedLabel = (n: number) => (n < 0.95 ? "slower" : n > 1.05 ? "faster" : "normal pace");

  function play(key: string, v: string, mood: string) {
    if (!samples) return;
    if (!audio.current) {
      audio.current = new Audio();
      audio.current.addEventListener("ended", () => setPlaying(null));
      audio.current.addEventListener("playing", () => setLoading(null));
      audio.current.addEventListener("error", () => {
        setPlaying(null);
        setLoading(null);
      });
    }
    const a = audio.current;
    a.pause();
    if (playing === key) return setPlaying(null);
    // The first play of a voice and mood is generated, so it can take a few seconds.
    a.src = `/api/voice-sample?voice=${encodeURIComponent(v)}&style=${encodeURIComponent(mood)}`;
    a.playbackRate = 1;
    setPlaying(key);
    setLoading(key);
    a.play().catch(() => {
      setPlaying(null);
      setLoading(null);
    });
  }
  const PlayBtn = ({ k, v, mood, label }: { k: string; v: string; mood: string; label: string }) =>
    samples ? (
      <button type="button" className={`play-btn${playing === k ? " on" : ""}`} onClick={() => play(k, v, mood)} aria-label={playing === k ? `Stop ${label}` : `Play ${label}`} title="Listen">
        {loading === k ? <Spinner size={16} /> : playing === k ? "■" : "▶"}
      </button>
    ) : null;

  return (
    <div className="voice-picker stack">
      <input type="hidden" name="voice_fields" value="1" />
      <input type="hidden" name="voice_choice" value={own ? "custom" : "default"} />
      {own && (
        <>
          <input type="hidden" name="voice_id" value={voiceId} />
          <input type="hidden" name="voice_style" value={style} />
          <input type="hidden" name="voice_speed" value={String(speed)} />
        </>
      )}

      <section className="dz">
        <h4>Who reads it</h4>
        <div className="look-grid">
          <button type="button" className={`look-card${!own ? " on" : ""}`} aria-pressed={!own} onClick={() => setOwn(false)}>
            <strong>My usual voice</strong>
            <span className="small muted">{nameOf(usual.voice_id)}, {moodOf(usual.style).toLowerCase()}, {speedLabel(usual.speed)}</span>
          </button>
          <button type="button" className={`look-card${own ? " on" : ""}`} aria-pressed={own} onClick={() => setOwn(true)}>
            <strong>A different voice or mood</strong>
            <span className="small muted">Just for this video</span>
          </button>
        </div>
      </section>

      {own && (
        <>
          <section className="dz">
            <h4>Voice</h4>
            <div className="mood-grid">
              {voices.map((v) => (
                <div key={v.id} className={`mood-card${voiceId === v.id ? " on" : ""}`}>
                  <button type="button" className="mood-pick" aria-pressed={voiceId === v.id} onClick={() => setVoiceId(v.id)}>
                    <strong>{v.name}</strong>
                    <span className="small muted">{v.description}</span>
                  </button>
                  <PlayBtn k={`v-${v.id}`} v={v.id} mood={style} label={`${v.name} sample`} />
                </div>
              ))}
            </div>
          </section>

          <section className="dz">
            <h4>Mood of the voice</h4>
            <div className="mood-grid">
              {moods.map((m) => (
                <div key={m.id} className={`mood-card${style === m.id ? " on" : ""}`}>
                  <button type="button" className="mood-pick" aria-pressed={style === m.id} onClick={() => setStyle(m.id)}>
                    <strong>{m.label}</strong>
                    <span className="small muted">{m.hint}</span>
                  </button>
                  <PlayBtn k={`m-${m.id}`} v={voiceId} mood={m.id} label={`${nameOf(voiceId)} sounding ${m.label.toLowerCase()}`} />
                </div>
              ))}
            </div>
          </section>

          <section className="dz">
            <h4>Pace</h4>
            <div className="music-picker">
              <div className="pills" role="radiogroup" aria-label="How fast the voice talks">
                {[{ v: 0.9, l: "Slower" }, { v: 1, l: "Normal" }, { v: 1.1, l: "Faster" }].map((x) => (
                  <button type="button" key={x.v} className={`pill${Math.abs(speed - x.v) < 0.03 ? " on" : ""}`} aria-pressed={Math.abs(speed - x.v) < 0.03} onClick={() => setSpeed(x.v)}>{x.l}</button>
                ))}
              </div>
            </div>
          </section>
          <p className="small muted" style={{ margin: 0 }}>
            {nameOf(voiceId)} will read this video. Mood: {moodOf(style)}. Pace: {speed < 0.95 ? "Slower" : speed > 1.05 ? "Faster" : "Normal"}.{samples ? " Press ▶ to hear a sample (the first one can take a few seconds)." : ""}
          </p>
        </>
      )}
      {!samples && <p className="small muted" style={{ margin: 0 }}>Samples play once the natural voices are connected (ELEVENLABS_API_KEY).</p>}
    </div>
  );
}
