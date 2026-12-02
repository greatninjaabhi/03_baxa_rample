// Music for videos: which track plays, how loud, and how it fades. Settings live
// on the business (the default for every video, automatic ones included) and can
// be overridden for one video. Tracks come from four places: Rample's starter
// library, licensed tracks the team configures (MUSIC_TRACKS), tracks the owner
// uploads, and tracks an AI composes for one video.

export const MOODS = ["upbeat", "chill", "warm", "cinematic", "energetic", "elegant", "playful"] as const;
export type Mood = (typeof MOODS)[number];

export const MOOD_LABEL: Record<Mood, string> = {
  upbeat: "Upbeat",
  chill: "Chill",
  warm: "Warm",
  cinematic: "Cinematic",
  energetic: "Energetic",
  elegant: "Elegant",
  playful: "Playful",
};

export const MOOD_HINT: Record<Mood, string> = {
  upbeat: "Bright and happy",
  chill: "Relaxed and easy",
  warm: "Friendly and homey",
  cinematic: "Big and dramatic",
  energetic: "Fast and punchy",
  elegant: "Calm and polished",
  playful: "Fun and bouncy",
};

/** What the AI composer is asked for, per mood. Always instrumental: the voiceover carries the words. */
export const MOOD_PROMPT: Record<Mood, string> = {
  upbeat: "bright feel-good pop, 118 bpm, clean electric guitar, claps, warm bass, positive and catchy",
  chill: "laid-back lo-fi, 80 bpm, soft keys, mellow drums, warm vinyl texture, relaxed",
  warm: "friendly acoustic folk-pop, 96 bpm, acoustic guitar, light percussion, cozy and welcoming",
  cinematic: "cinematic build, 70 bpm, strings and soft piano, slow swell, inspiring",
  energetic: "high-energy electronic, 128 bpm, punchy kick, driving synth bass, exciting",
  elegant: "elegant modern piano with soft strings, 76 bpm, refined and calm",
  playful: "playful quirky pop, 112 bpm, pizzicato, bouncy bass, whistles, fun",
};

export const VOLUMES = ["quiet", "medium", "loud"] as const;
export type Volume = (typeof VOLUMES)[number];
export const VOLUME_GAIN: Record<Volume, number> = { quiet: 0.3, medium: 0.55, loud: 0.8 };
export const VOLUME_LABEL: Record<Volume, string> = { quiet: "Quiet", medium: "Medium", loud: "Loud" };

/** The mix: how loud, fades, and whether the music drops under the voice. */
export interface MusicMix {
  volume: Volume;
  fade_in: boolean;
  fade_out: boolean;
  /** Music gets softer while someone is speaking. */
  duck: boolean;
}

/** The business default, used for every new video (automatic videos included). */
export interface MusicSettings extends MusicMix {
  /** rample: Rample picks a track that fits each video; my_track: always the owner's chosen track; none: no music. */
  mode: "rample" | "my_track" | "none";
  /** "auto" lets the video's plan choose the mood. */
  mood: Mood | "auto";
  /** The track used in my_track mode. */
  track_id: string | null;
  /** When Rample picks: compose a new track for each video with AI (when available), instead of the library. */
  ai: boolean;
}

/** One video's choice. null fields fall back to the business settings. */
export interface VideoMusic {
  mode: "auto" | "track" | "none";
  mood: Mood | null;
  track_id: string | null;
  volume: Volume | null;
  fade_in: boolean | null;
  fade_out: boolean | null;
  duck: boolean | null;
}

export const DEFAULT_MUSIC: MusicSettings = { mode: "rample", mood: "auto", track_id: null, ai: true, volume: "medium", fade_in: true, fade_out: true, duck: true };

const oneOf = <T extends string>(list: readonly T[], v: unknown): T | null => (typeof v === "string" && (list as readonly string[]).includes(v) ? (v as T) : null);
const bool = (v: unknown, d: boolean) => (typeof v === "boolean" ? v : d);
const id = (v: unknown) => (typeof v === "string" && /^[A-Za-z0-9_:.-]{1,120}$/.test(v) ? v : null);

export function normalizeMusicSettings(raw: unknown): MusicSettings {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const mode = oneOf(["rample", "my_track", "none"] as const, r.mode) ?? DEFAULT_MUSIC.mode;
  const track_id = id(r.track_id);
  return {
    mode: mode === "my_track" && !track_id ? "rample" : mode,
    mood: r.mood === "auto" ? "auto" : (oneOf(MOODS, r.mood) ?? "auto"),
    track_id,
    ai: bool(r.ai, DEFAULT_MUSIC.ai),
    volume: oneOf(VOLUMES, r.volume) ?? DEFAULT_MUSIC.volume,
    fade_in: bool(r.fade_in, true),
    fade_out: bool(r.fade_out, true),
    duck: bool(r.duck, true),
  };
}

export function normalizeVideoMusic(raw: unknown): VideoMusic | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const mode = oneOf(["auto", "track", "none"] as const, r.mode);
  if (!mode) return null;
  const track_id = id(r.track_id);
  const nb = (v: unknown) => (typeof v === "boolean" ? v : null);
  return {
    mode: mode === "track" && !track_id ? "auto" : mode,
    mood: oneOf(MOODS, r.mood),
    track_id,
    volume: oneOf(VOLUMES, r.volume),
    fade_in: nb(r.fade_in),
    fade_out: nb(r.fade_out),
    duck: nb(r.duck),
  };
}

/** Claude's free-text music mood ("upbeat acoustic", "calm") mapped to a library mood. */
export function moodFromText(text: string | null | undefined): Mood {
  const t = (text ?? "").toLowerCase();
  const direct = MOODS.find((m) => t.includes(m));
  if (direct) return direct;
  const words: [RegExp, Mood][] = [
    [/calm|relax|lo-?fi|mellow|soft|gentle|ambient|spa/, "chill"],
    [/cozy|acoustic|friendly|homey|folk|heart/, "warm"],
    [/epic|dramatic|inspir|orchestr|film|grand/, "cinematic"],
    [/fast|hype|drive|intense|workout|electronic|dance|edm/, "energetic"],
    [/luxur|classy|refined|piano|sophistic|jazz/, "elegant"],
    [/fun|quirk|bouncy|cute|silly|whims/, "playful"],
    [/happy|bright|positive|pop|sunny|cheer/, "upbeat"],
  ];
  return words.find(([re]) => re.test(t))?.[1] ?? "upbeat";
}

/** What one video will actually do, after the video choice and the business default are combined. */
export interface ResolvedChoice extends MusicMix {
  kind: "none" | "track" | "pick";
  /** kind "track": this exact track. */
  track_id: string | null;
  /** kind "pick": the mood to pick (or compose) for. */
  mood: Mood;
  /** kind "pick": compose a new track with AI when that is available. */
  ai: boolean;
}

export function resolveChoice(settings: MusicSettings, video: VideoMusic | null, planMood: string | null | undefined): ResolvedChoice {
  const mix: MusicMix = {
    volume: video?.volume ?? settings.volume,
    fade_in: video?.fade_in ?? settings.fade_in,
    fade_out: video?.fade_out ?? settings.fade_out,
    duck: video?.duck ?? settings.duck,
  };
  const mood: Mood = video?.mood ?? (settings.mood !== "auto" ? settings.mood : moodFromText(planMood));
  if (video?.mode === "none") return { ...mix, kind: "none", track_id: null, mood, ai: false };
  if (video?.mode === "track" && video.track_id) return { ...mix, kind: "track", track_id: video.track_id, mood, ai: false };
  if (!video || video.mode === "auto") {
    if (!video && settings.mode === "none") return { ...mix, kind: "none", track_id: null, mood, ai: false };
    if (!video && settings.mode === "my_track" && settings.track_id) return { ...mix, kind: "track", track_id: settings.track_id, mood, ai: false };
  }
  return { ...mix, kind: "pick", track_id: null, mood, ai: settings.ai };
}

/** Plain words for what a choice does, for the owner. */
export function describeChoice(c: ResolvedChoice, trackTitle?: string | null): string {
  if (c.kind === "none") return "No music";
  const mix = `${VOLUME_LABEL[c.volume].toLowerCase()} volume${c.duck ? ", softer under the voice" : ""}`;
  if (c.kind === "track") return `${trackTitle ? `“${trackTitle}”` : "Your chosen track"}, ${mix}`;
  return `${MOOD_LABEL[c.mood]} music picked by Rample${c.ai ? " (a new track made for the video when possible)" : ""}, ${mix}`;
}

/** The ffmpeg audio filter for the music bed, before it is mixed with the voice. */
export function musicFilter(mix: MusicMix, totalS: number): string {
  const parts = ["aformat=sample_rates=44100:channel_layouts=stereo", `volume=${VOLUME_GAIN[mix.volume]}`];
  if (mix.fade_in) parts.push("afade=t=in:d=0.6");
  if (mix.fade_out) parts.push(`afade=t=out:st=${Math.max(0, totalS - 1.2).toFixed(2)}:d=1.2`);
  parts.push(`atrim=duration=${totalS}`);
  return parts.join(",");
}

/** Starter library shipped with Rample (original tracks made for it, free to use in any video). */
export const STARTER_TRACKS: { id: string; title: string; mood: Mood; file: string }[] = [
  { id: "starter:upbeat-sunny-street", title: "Sunny Street", mood: "upbeat", file: "upbeat-sunny-street.mp3" },
  { id: "starter:upbeat-good-morning", title: "Good Morning", mood: "upbeat", file: "upbeat-good-morning.mp3" },
  { id: "starter:chill-slow-sunday", title: "Slow Sunday", mood: "chill", file: "chill-slow-sunday.mp3" },
  { id: "starter:chill-coffee-steam", title: "Coffee Steam", mood: "chill", file: "chill-coffee-steam.mp3" },
  { id: "starter:warm-front-porch", title: "Front Porch", mood: "warm", file: "warm-front-porch.mp3" },
  { id: "starter:warm-hometown", title: "Hometown", mood: "warm", file: "warm-hometown.mp3" },
  { id: "starter:cinematic-open-doors", title: "Open Doors", mood: "cinematic", file: "cinematic-open-doors.mp3" },
  { id: "starter:energetic-full-speed", title: "Full Speed", mood: "energetic", file: "energetic-full-speed.mp3" },
  { id: "starter:elegant-golden-hour", title: "Golden Hour", mood: "elegant", file: "elegant-golden-hour.mp3" },
  { id: "starter:playful-pop-in", title: "Pop In", mood: "playful", file: "playful-pop-in.mp3" },
];

/** Licensed tracks from MUSIC_TRACKS: "mood|Title|url" or "mood:url" or a bare url, comma separated. */
export function licensedTracks(env: string | undefined): { id: string; title: string; mood: Mood; url: string }[] {
  return (env ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((entry, i) => {
      const parts = entry.split("|");
      let mood: Mood = MOODS[i % MOODS.length];
      let title = `Licensed track ${i + 1}`;
      let url = entry;
      if (parts.length === 3) {
        mood = oneOf(MOODS, parts[0].trim()) ?? mood;
        title = parts[1].trim() || title;
        url = parts[2].trim();
      } else {
        const m = entry.match(/^([a-z]+):(https?:\/\/.+)$/);
        if (m && oneOf(MOODS, m[1])) {
          mood = m[1] as Mood;
          url = m[2];
        }
      }
      return { id: `licensed:${i}`, title, mood, url };
    })
    .filter((t) => /^https?:\/\//.test(t.url));
}

/** A stable pick among several tracks for the same mood, so one video keeps its track across re-assemblies. */
export function stablePick<T>(list: T[], key: string): T | null {
  if (!list.length) return null;
  let h = 0;
  for (const c of key) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return list[h % list.length];
}
