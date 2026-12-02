// Music: the business default (also used by automatic videos), a per-video
// choice, the starter library, AI-composed tracks (through a stand-in for Pika),
// owner uploads, the mix, and Ask Rample. Changing music never re-makes a scene.
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rample-music-"));
Object.assign(process.env, {
  PGLITE_DIR: "memory://",
  STORAGE_DIR: path.join(tmp, "storage"),
  AI_MODE: "mock",
  SOCIAL_MODE: "mock",
  PUBLISH_POLL_SECONDS: "0",
  VOICE_BUILTIN: "on",
  APP_SECRET: "test-secret-0123456789",
  PRE_PRODUCTION: "false",
  DRIVE_TICK_MS: "0",
});
delete process.env.PIKA_API_KEY;
delete process.env.MUSIC_TRACKS;

const db = await import("@/lib/server/db");
const { setAdapter } = await import("@/lib/server/providers");
const { fakeProvider } = await import("./support/fake-provider");
setAdapter(fakeProvider);
const { createUser } = await import("@/lib/server/accounts");
const { uploadPhoto } = await import("@/lib/server/pipeline/assets");
const sb = await import("@/lib/server/pipeline/storyboard");
const drive = await import("@/lib/server/drive");
const editor = await import("@/lib/server/pipeline/editor");
const { latestFinalVideo, applyComposedTrack } = await import("@/lib/server/pipeline/assemble");
const music = await import("@/lib/server/music");
const core = await import("@/lib/core/music");
const { assembleWithFfmpeg } = await import("@/lib/server/media/assembly");
const { ffmpegPath, probe } = await import("@/lib/server/media/ffmpeg");
const { mockAi } = await import("@/lib/server/ai/mock");
const usage = await import("@/lib/server/usage");

let owner: { id: string };
let businessId: string;
let projectId: string;
const STARTER = path.join(process.cwd(), "assets", "music", "warm-front-porch.mp3");

function photo(name: string): Buffer {
  const f = path.join(tmp, name);
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=1600x1200:rate=1", "-frames:v", "1", f]);
  return fs.readFileSync(f);
}
const jobCount = async () => (await db.one<{ n: number }>("SELECT COUNT(*)::int AS n FROM render_jobs WHERE project_id = $1", [projectId])).n;
const project = async () => db.one<{ id: string; business_id: string; music: Record<string, unknown> | null }>("SELECT * FROM projects WHERE id = $1", [projectId]);

beforeAll(async () => {
  await db.getDb();
  owner = await createUser("music@example.com", "correct horse battery");
  businessId = (await db.one<{ id: string }>("SELECT id FROM business_profiles WHERE owner_user_id = $1", [owner.id])).id;
  await db.q("UPDATE business_profiles SET name='Fresh Fades', business_type='barbershop', audience='local men', tone='confident' WHERE id=$1", [businessId]);
  for (const n of ["storefront.jpg", "sign.jpg", "interior.jpg", "chair.jpg", "products.jpg", "finished.jpg", "waiting.jpg"]) {
    await uploadPhoto({ businessId, actor: owner.id, filename: n, data: photo(n), rightsConfirmed: true, customerFace: false, consent: false });
  }
  const p = await sb.createManualProject({ businessId, actor: owner.id, prompt: "Show off the shop" });
  projectId = p.id;
  const v = await sb.generateStoryboard(p.id, owner.id);
  await sb.approveVersion(p.id, businessId, v.version, owner.id);
  expect(await drive.driveProject(projectId, Date.now() + 10 * 60_000)).toBe(false);
}, 120_000);

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.PIKA_API_KEY;
  delete process.env.MUSIC_TRACKS;
});

afterAll(async () => {
  await db.resetDbForTests();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("music settings", () => {
  it("defaults to Rample picking music, and older businesses get the same", () => {
    expect(core.normalizeMusicSettings({})).toEqual(core.DEFAULT_MUSIC);
    expect(core.normalizeMusicSettings({ mode: "my_track" }).mode).toBe("rample"); // no track: falls back
    expect(core.normalizeMusicSettings({ mode: "jazz", volume: 11, mood: "sad" })).toMatchObject({ mode: "rample", volume: "medium", mood: "auto" });
  });

  it("combines a video's choice with the business default", () => {
    const s = core.normalizeMusicSettings({ mode: "my_track", track_id: "mus_1", volume: "quiet" });
    expect(core.resolveChoice(s, null, "calm")).toMatchObject({ kind: "track", track_id: "mus_1", volume: "quiet" });
    expect(core.resolveChoice(s, core.normalizeVideoMusic({ mode: "none" }), "calm").kind).toBe("none");
    expect(core.resolveChoice(s, core.normalizeVideoMusic({ mode: "auto", mood: "energetic", volume: "loud" }), "calm")).toMatchObject({ kind: "pick", mood: "energetic", volume: "loud" });
    expect(core.resolveChoice(core.normalizeMusicSettings({ mode: "none" }), null, null).kind).toBe("none");
    expect(core.resolveChoice(core.DEFAULT_MUSIC, null, "relaxing spa vibes")).toMatchObject({ kind: "pick", mood: "chill", ai: true });
  });

  it("maps the plan's words to a mood", () => {
    expect(core.moodFromText("upbeat acoustic")).toBe("upbeat");
    expect(core.moodFromText("epic and inspiring")).toBe("cinematic");
    expect(core.moodFromText("cozy")).toBe("warm");
    expect(core.moodFromText("")).toBe("upbeat");
  });

  it("reads licensed tracks with a mood and title", () => {
    const t = core.licensedTracks("chill|Lazy River|https://cdn.example/a.mp3, energetic:https://cdn.example/b.mp3, not a url");
    expect(t).toEqual([
      { id: "licensed:0", title: "Lazy River", mood: "chill", url: "https://cdn.example/a.mp3" },
      { id: "licensed:1", title: "Licensed track 2", mood: "energetic", url: "https://cdn.example/b.mp3" },
    ]);
  });

  it("mixes the volume and fades the owner chose", () => {
    expect(core.musicFilter({ volume: "quiet", fade_in: false, fade_out: true, duck: true }, 10)).toBe("aformat=sample_rates=44100:channel_layouts=stereo,volume=0.3,afade=t=out:st=8.80:d=1.2,atrim=duration=10");
  });

  it("ships a starter track for every mood, and only serves those files", async () => {
    for (const m of core.MOODS) expect(core.STARTER_TRACKS.some((t) => t.mood === m), m).toBe(true);
    for (const t of core.STARTER_TRACKS) expect(fs.existsSync(path.join(process.cwd(), "assets", "music", t.file)), t.file).toBe(true);
    const { GET } = await import("@/app/api/music/[file]/route");
    expect((await GET(new Request("http://x"), { params: Promise.resolve({ file: "chill-slow-sunday.mp3" }) })).status).toBe(200);
    expect((await GET(new Request("http://x"), { params: Promise.resolve({ file: "../../package.json" }) })).status).toBe(404);
  });
});

describe("music in videos", () => {
  it("a new video gets a library track for its mood, and records what it used", async () => {
    const fv = (await latestFinalVideo(projectId))!;
    expect(fv.music_used).toMatchObject({ kind: "pick", source: "starter", volume: "medium", duck: true });
    expect((fv.music_used as { track_id: string }).track_id).toMatch(/^starter:/);
    const { localPath } = await import("@/lib/server/storage");
    expect((await probe(await localPath(fv.file_path!))).hasAudio).toBe(true);
  });

  it("changing the music only re-assembles: no scene is re-made", async () => {
    const before = await jobCount();
    const r = await editor.applyEditorChange(projectId, businessId, owner.id, { note: "music", music: { set: core.normalizeVideoMusic({ mode: "track", track_id: "starter:cinematic-open-doors", volume: "loud", duck: false }) } });
    expect(r.kind).toBe("reassemble");
    await editor.reassembleForEditor(r.reassemble!.versionId, r.reassemble!.style);
    const fv = (await latestFinalVideo(projectId))!;
    expect(fv.music_used).toMatchObject({ kind: "track", track_id: "starter:cinematic-open-doors", title: "Open Doors", volume: "loud", duck: false });
    expect(await jobCount()).toBe(before);
    // The same choice again changes nothing.
    expect((await editor.applyEditorChange(projectId, businessId, owner.id, { note: "music", music: { set: core.normalizeVideoMusic((await project()).music) } })).kind).toBe("none");
  });

  it("no music leaves a silent bed; the business default applies when the video follows it", async () => {
    let r = await editor.applyEditorChange(projectId, businessId, owner.id, { note: "music", music: { set: core.normalizeVideoMusic({ mode: "none" }) } });
    await editor.reassembleForEditor(r.reassemble!.versionId, r.reassemble!.style);
    expect((await latestFinalVideo(projectId))!.music_used).toMatchObject({ kind: "none", track_id: null });
    await music.saveBusinessMusic(businessId, { mode: "my_track", track_id: "starter:elegant-golden-hour" }, owner.id);
    r = await editor.applyEditorChange(projectId, businessId, owner.id, { note: "music", music: { set: null } });
    await editor.reassembleForEditor(r.reassemble!.versionId, r.reassemble!.style);
    expect((await latestFinalVideo(projectId))!.music_used).toMatchObject({ kind: "track", track_id: "starter:elegant-golden-hour" });
    await expect(music.saveBusinessMusic(businessId, { mode: "my_track", track_id: "mus_missing" }, owner.id)).rejects.toThrow(/not found/);
    await music.saveBusinessMusic(businessId, { mode: "rample", track_id: null }, owner.id);
  });

  it("a re-assembly that fails early does not leave the editor locked", async () => {
    const fv = (await latestFinalVideo(projectId))!;
    const [scene] = await sb.getScenes(fv.storyboard_version_id);
    await db.q("UPDATE scenes SET clip_path = 'missing/clip.mp4' WHERE id = $1", [scene.id]);
    const r = await editor.applyEditorChange(projectId, businessId, owner.id, { note: "music", music: { set: core.normalizeVideoMusic({ mode: "auto", mood: "playful" }) } });
    await editor.reassembleForEditor(r.reassemble!.versionId, r.reassemble!.style);
    await db.q("UPDATE scenes SET clip_path = $2 WHERE id = $1", [scene.id, scene.clip_path]);
    expect((await latestFinalVideo(projectId))!.assembly_status).toBe("failed");
    const ctx = await editor.editorContext(projectId, businessId);
    expect(ctx.locked).toBeNull();
    expect(ctx.p.failure_reason).toMatch(/could not be applied/);
    await db.q("UPDATE projects SET failure_reason = NULL WHERE id = $1", [projectId]);
  });

  it("louder music is louder in the finished mix", async () => {
    const clip = path.join(tmp, "c.mp4");
    execFileSync(ffmpegPath(), ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=720x1280:rate=30:duration=4", "-pix_fmt", "yuv420p", clip]);
    const level = async (volume: "quiet" | "loud") => {
      const out = path.join(tmp, `${volume}.mp4`);
      await assembleWithFfmpeg({ scenes: [{ order: 1, durationS: 4, treatment: "animate", clipFile: clip, photoFile: clip, onScreenText: "", voiceover: "", voiceoverFile: null }], logoFile: null, music: { file: STARTER, mix: { volume, fade_in: false, fade_out: false, duck: true } }, outFile: out, overlays: [] });
      const r = spawnSync(ffmpegPath(), ["-hide_banner", "-i", out, "-af", "volumedetect", "-f", "null", "-"], { encoding: "utf8" });
      return Number(/mean_volume: (-?[\d.]+) dB/.exec(r.stderr)![1]);
    };
    expect((await level("loud")) - (await level("quiet"))).toBeGreaterThan(5);
  }, 60_000);
});

describe("AI-composed music (Pika)", () => {
  interface Sent { url: string; method: string; body: Record<string, unknown> | null }
  function stubPika(state: () => "running" | "completed" | "failed") {
    const sent: Sent[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      sent.push({ url, method: String(init?.method ?? "GET"), body: init?.body ? JSON.parse(String(init.body)) : null });
      if (url.endsWith(".mp3")) return new Response(new Uint8Array(fs.readFileSync(STARTER)), { status: 200 });
      if (url.includes("/v1/media/pika/pika-audio/pika-music")) return new Response(JSON.stringify({ id: "media_m1", status: "queued" }), { status: 200 });
      const st = state();
      return new Response(JSON.stringify(st === "completed" ? { id: "media_m1", status: "completed", output: { audio: { url: "https://api.dev.pika.art/v1/files/audio_1.mp3" } }, billing: { state: "settled", charge_micro_usd: 4500 } } : { id: "media_m1", status: st, ...(st === "failed" ? { error: { code: "content_moderation" } } : {}) }), { status: 200 });
    });
    return sent;
  }

  it("is offered only with a Pika key", async () => {
    expect(music.composeAvailable()).toBe(false);
    await expect(music.startComposition({ businessId, projectId, mood: "warm", durationS: 12 })).rejects.toThrow(/PIKA_API_KEY/);
    process.env.PIKA_API_KEY = "pk";
    expect(music.composeAvailable()).toBe(true);
  });

  it("composes an instrumental track as long as the video, stores it, and records its cost", async () => {
    process.env.PIKA_API_KEY = "pk";
    let state: "running" | "completed" = "running";
    const sent = stubPika(() => state);
    const row = await music.startComposition({ businessId, projectId, mood: "warm", durationS: 12.5 });
    expect(row).toMatchObject({ status: "generating", provider_request_id: "media_m1", mood: "warm" });
    expect(sent[0].body).toMatchObject({ duration: 14, rewrite_prompt: false });
    expect(String(sent[0].body!.prompt)).toMatch(/Instrumental only/);
    expect(await music.waitingForMusic({ ...(await project()), music: { mode: "auto", mood: "warm" } }, "warm")).toBe(true);
    expect(await music.pollCompositions()).toBe(0); // still running
    state = "completed";
    expect(await music.pollCompositions()).toBe(1);
    const ready = await db.one<{ status: string; storage_path: string; cost_usd: number; duration_s: number }>("SELECT * FROM music_tracks WHERE id = $1", [row.id]);
    expect(ready.status).toBe("ready");
    expect(Number(ready.cost_usd)).toBeCloseTo(0.0045);
    expect(Number(ready.duration_s)).toBeGreaterThan(20);
    // A video set to "Rample picks" in this mood uses its own composed track.
    await db.q("UPDATE projects SET music = $2 WHERE id = $1", [projectId, JSON.stringify({ mode: "auto", mood: "warm" })]);
    const m = await music.musicForVideo(await project(), "warm");
    expect(m.used).toMatchObject({ track_id: row.id, source: "generated" });
    // Its cost is part of the video's cost.
    const cost = (await usage.projectCosts([projectId])).get(projectId)!;
    const renders = (await db.one<{ n: number }>("SELECT COALESCE(SUM(credits_used),0) AS n FROM render_jobs WHERE project_id = $1 AND status = 'succeeded'", [projectId])).n;
    expect(cost.video).toBeCloseTo(Number(renders) + 0.0045, 4);
  });

  it("'make a new track' composes first, then replaces the video's music when it is ready", async () => {
    process.env.PIKA_API_KEY = "pk";
    let state: "running" | "completed" = "running";
    stubPika(() => state);
    const before = await jobCount();
    const r = await editor.applyEditorChange(projectId, businessId, owner.id, { note: "new song", music: { compose: "playful" } });
    expect(r.kind).toBe("composing");
    const track = await db.one<{ id: string; apply_on_ready: boolean }>("SELECT * FROM music_tracks WHERE project_id = $1 AND mood = 'playful'", [projectId]);
    expect(track.apply_on_ready).toBe(true);
    state = "completed";
    await music.pollCompositions(new Date(), applyComposedTrack);
    const fv = (await latestFinalVideo(projectId))!;
    expect(fv.music_used).toMatchObject({ kind: "track", track_id: track.id, source: "generated" });
    expect(await jobCount()).toBe(before);
  });

  it("a failed or slow composition falls back to the library", async () => {
    process.env.PIKA_API_KEY = "pk";
    stubPika(() => "failed");
    const row = await music.startComposition({ businessId, projectId, mood: "chill", durationS: 10, fresh: true });
    await music.pollCompositions();
    expect((await db.one<{ status: string; error: string }>("SELECT * FROM music_tracks WHERE id = $1", [row.id])).error).toMatch(/content_moderation/);
    await db.q("UPDATE projects SET music = $2 WHERE id = $1", [projectId, JSON.stringify({ mode: "auto", mood: "chill" })]);
    expect((await music.musicForVideo(await project(), "chill")).used.source).toBe("starter");
    // ensureVideoMusic does not retry a mood that failed for this video.
    await music.ensureVideoMusic(await project(), "chill", 10);
    expect((await db.one<{ n: number }>("SELECT COUNT(*)::int AS n FROM music_tracks WHERE project_id = $1 AND mood = 'chill'", [projectId])).n).toBe(1);
    // Timed out compositions are given up.
    const slow = await music.startComposition({ businessId, projectId, mood: "elegant", durationS: 10 });
    await music.pollCompositions(new Date(Date.now() + music.COMPOSE_TIMEOUT_MS + 1000));
    expect((await db.one<{ status: string }>("SELECT status FROM music_tracks WHERE id = $1", [slow.id])).status).toBe("failed");
  });
});

describe("owner uploads", () => {
  it("joins the pieces, converts to MP3 and adds the song", async () => {
    const data = fs.readFileSync(STARTER);
    const half = Math.ceil(data.length / 2);
    await music.putUploadChunk(businessId, "upload-abc123", 0, data.subarray(0, half));
    await music.putUploadChunk(businessId, "upload-abc123", 1, data.subarray(half));
    await expect(music.finishUpload({ businessId, actor: owner.id, uploadId: "upload-abc123", parts: 2, title: "Shop song", rights: false, mood: "warm" })).rejects.toThrow(/right to use/);
    const row = await music.finishUpload({ businessId, actor: owner.id, uploadId: "upload-abc123", parts: 2, title: "Shop song", rights: true, mood: "warm" });
    expect(row).toMatchObject({ source: "upload", status: "ready", title: "Shop song", mood: "warm" });
    expect(Number(row.duration_s)).toBeGreaterThan(25);
    const tracks = await music.listTracks(businessId);
    expect(tracks.find((t) => t.id === row.id)).toMatchObject({ group: "yours", status: "ready" });
    expect(tracks.filter((t) => t.group === "starter")).toHaveLength(core.STARTER_TRACKS.length);
    // Every new video can use it; removing it sends videos back to Rample's picks.
    await music.saveBusinessMusic(businessId, { mode: "my_track", track_id: row.id }, owner.id);
    expect((await music.musicForVideo({ ...(await project()), music: null }, "upbeat")).used).toMatchObject({ track_id: row.id, source: "upload" });
    await music.deleteTrack(businessId, row.id, owner.id);
    expect((await music.businessMusic(businessId)).mode).toBe("rample");
  });

  it("refuses files that are not audio, and bad upload ids", async () => {
    await music.putUploadChunk(businessId, "upload-notaudio", 0, Buffer.from("this is not music at all"));
    await expect(music.finishUpload({ businessId, actor: owner.id, uploadId: "upload-notaudio", parts: 1, title: "x", rights: true, mood: null })).rejects.toThrow(/not audio/);
    await expect(music.putUploadChunk(businessId, "../../etc", 0, Buffer.from("x"))).rejects.toThrow(/not valid/);
  });
});

describe("Ask Rample", () => {
  const plan = (instruction: string) =>
    mockAi.planEdit({ instruction, business: {}, assets: [], video: { scenes: [], caption: "", hashtags: [], text_style: {}, voice_mode: "continuous", music: { current: null, tracks: [{ track_id: "mus_x", title: "Shop song", mood: "warm", kind: "yours" }] } } } as never);

  it("understands music requests", async () => {
    expect((await plan("Make the music calmer")).music).toMatchObject({ mood: "chill" });
    expect((await plan("no music please")).music).toMatchObject({ mode: "none" });
    expect((await plan("Make a new song for this")).music).toMatchObject({ new_track: true });
    expect((await plan("use shop song as the music")).music).toMatchObject({ mode: "track", track_id: "mus_x" });
    expect((await plan("turn down the music")).music).toMatchObject({ volume: "quiet" });
  });

  it("turns a plan into this video's music choice", () => {
    const p = { music: { mode: "track", track_id: "starter:warm-hometown", volume: "loud" } };
    const base = { summary: "", cannot_do: null, voice_mode: null, caption: null, hashtags: null, text_style: null, scenes: [] };
    expect(editor.musicFromPlan({ ...base, music: { mode: null, mood: "chill", track_id: null, volume: null, duck: null, new_track: null } }, p)?.set).toMatchObject({ mode: "auto", mood: "chill", track_id: null, volume: "loud" });
    expect(editor.musicFromPlan({ ...base, music: { mode: null, mood: "energetic", track_id: null, volume: null, duck: null, new_track: true } }, p)?.compose).toBe("energetic");
    expect(editor.musicFromPlan({ ...base, music: null }, p)).toBeUndefined();
  });
});
