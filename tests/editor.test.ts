// Advanced editor and continuous voiceover. The rule under test: only what
// changes is redone. Text, caption, style and voiceover edits never re-animate a
// scene (no new render jobs); a redo or replace re-animates that scene only.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rample-editor-"));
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

const db = await import("@/lib/server/db");
const { setAdapter } = await import("@/lib/server/providers");
const { fakeProvider } = await import("./support/fake-provider");
setAdapter(fakeProvider);
const { createUser } = await import("@/lib/server/accounts");
const { uploadPhoto } = await import("@/lib/server/pipeline/assets");
const sb = await import("@/lib/server/pipeline/storyboard");
const drive = await import("@/lib/server/drive");
const editor = await import("@/lib/server/pipeline/editor");
const { latestFinalVideo } = await import("@/lib/server/pipeline/assemble");
const { probe } = await import("@/lib/server/media/ffmpeg");
const { localPath } = await import("@/lib/server/storage");
const { planOverlays, speechWindows } = await import("@/lib/core/text-plan");
const { normalizeCaptionStyle } = await import("@/lib/core/caption-style");
const { validateStoryboard } = await import("@/lib/core/storyboard-rules");
const { NO_TEXT_IN_CLIP } = await import("@/lib/server/pipeline/render");

let owner: { id: string };
let businessId: string;
let projectId: string;

function photo(name: string): Buffer {
  const f = path.join(tmp, name);
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=1600x1200:rate=1", "-frames:v", "1", f]);
  return fs.readFileSync(f);
}

const jobCount = async () => (await db.one<{ n: number }>("SELECT COUNT(*)::int AS n FROM render_jobs WHERE project_id = $1", [projectId])).n;
const finish = async () => expect(await drive.driveProject(projectId, Date.now() + 10 * 60_000)).toBe(false);
const clips = async () => {
  const fv = (await latestFinalVideo(projectId))!;
  return (await sb.getScenes(fv.storyboard_version_id)).map((s) => s.clip_path);
};

beforeAll(async () => {
  await db.getDb();
  owner = await createUser("owner@example.com", "correct horse battery");
  businessId = (await db.one<{ id: string }>("SELECT id FROM business_profiles WHERE owner_user_id = $1", [owner.id])).id;
  await db.q("UPDATE business_profiles SET name='Fresh Fades', business_type='barbershop', audience='local men', tone='confident' WHERE id=$1", [businessId]);
  for (const n of ["storefront.jpg", "sign.jpg", "interior.jpg", "chair.jpg", "products.jpg", "finished.jpg", "waiting.jpg"]) {
    await uploadPhoto({ businessId, actor: owner.id, filename: n, data: photo(n), rightsConfirmed: true, customerFace: false, consent: false });
  }
  const p = await sb.createManualProject({ businessId, actor: owner.id, prompt: "Show off the shop" });
  projectId = p.id;
  const v = await sb.generateStoryboard(p.id, owner.id);
  await sb.approveVersion(p.id, businessId, v.version, owner.id);
  await finish();
});

afterAll(async () => {
  await db.resetDbForTests();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("continuous voiceover and the text layer", () => {
  it("is the default: one voiceover across the whole video, with an audio track", async () => {
    const fv = (await latestFinalVideo(projectId))!;
    expect(fv.voice_mode_used).toBe("continuous");
    expect(fv.technical_check_status).toBe("passed");
    const pr = await probe(await localPath(fv.file_path!));
    expect(pr.hasAudio).toBe(true);
    expect(pr.width).toBe(1080);
  });

  it("times each scene's words from the voice provider, or by length of text", () => {
    const lines = ["Fresh cuts", "", "Book today now"];
    const words = [0, 1, 2, 3, 4].map((i) => ({ startMs: i * 500, endMs: i * 500 + 400 }));
    expect(speechWindows(lines, 2500, words, 0.25)).toEqual([{ startS: 0.25, endS: 1.15 }, null, { startS: 1.25, endS: 2.65 }]);
    const byText = speechWindows(lines, 3000, null, 0);
    expect(byText[0]!.startS).toBe(0);
    expect(byText[1]).toBeNull();
    expect(byText[2]!.endS).toBe(3);
  });

  it("draws text on video time; continuous subtitles follow the speech across a cut", () => {
    const style = normalizeCaptionStyle({ text_mode: "captions" });
    const scenes = [
      { scene_order: 1, role: "hook", duration_s: 3, treatment: "animate" as const, on_screen_text: "Fresh Fades", voiceover: "Fresh cuts all week", detail_kind: "none" as const, detail_text: null },
      { scene_order: 2, role: "cta", duration_s: 4, treatment: "animate" as const, on_screen_text: "", voiceover: "Book today", detail_kind: "none" as const, detail_text: null },
    ];
    const details = { offer: null, services: [], address: "", hours: "", promotionDays: [], cta: "" };
    const perScene = planOverlays(scenes, style, null, details, { voiceMode: "per_scene" });
    expect(perScene.find((o) => o.kind === "subtitle" && o.scene_order === 2)!.startS).toBe(3);
    const continuous = planOverlays(scenes, style, null, details, { voiceMode: "continuous", windows: [{ startS: 0.25, endS: 3.6 }, { startS: 3.7, endS: 4.6 }] });
    const first = continuous.filter((o) => o.kind === "subtitle" && o.scene_order === 1);
    expect(first[0].startS).toBe(0.25);
    expect(first[first.length - 1].endS).toBeGreaterThan(3); // runs over the cut while it is still being said
    expect(continuous.find((o) => o.kind === "overlay")!.endS).toBe(3);
  });

  it("checks only the whole script in continuous mode, each line in per-scene mode", () => {
    const assets = [{ id: "a1", eligible: true, reason: null }] as never;
    const scenes = [
      { role: "hook", duration_s: 2, treatment: "animate", on_screen_text: "", voiceover: "one two three four five six seven eight nine ten", background_asset_id: "a1", shot_type: "wide", motion_prompt: "slow push in", subject_description: "" },
      { role: "cta", duration_s: 8, treatment: "animate", on_screen_text: "", voiceover: "", background_asset_id: "a1", shot_type: "wide", motion_prompt: "slow push in", subject_description: "" },
    ] as never[];
    expect(validateStoryboard(scenes, { assets, voiceMode: "per_scene" }).errors.join(" ")).toMatch(/Scene 1 voiceover has 10 words/);
    expect(validateStoryboard(scenes, { assets, voiceMode: "continuous" }).errors.join(" ")).not.toMatch(/voiceover has/);
  });

  it("never asks a video model for text", () => {
    expect(NO_TEXT_IN_CLIP).toMatch(/Do not add any captions/);
  });
});

describe("advanced editor: only what changes is redone", () => {
  it("text and voiceover edits reuse every scene: no render jobs", async () => {
    const before = await jobCount();
    const oldClips = await clips();
    const r = await editor.applyEditorChange(projectId, businessId, owner.id, {
      note: "test",
      scenes: [{ scene_order: 1, on_screen_text: "Fresh Fades" }, { scene_order: 2, voiceover: "Walk in any day this week." }],
    });
    expect(r).toMatchObject({ kind: "render", rerender: [] });
    await finish();
    expect(await jobCount()).toBe(before);
    expect(await clips()).toEqual(oldClips);
    const fv = (await latestFinalVideo(projectId))!;
    expect(fv.revision).toBeGreaterThan(1);
    expect((await sb.getScenes(fv.storyboard_version_id)).find((s) => s.scene_order === 2)!.voiceover).toBe("Walk in any day this week.");
  });

  it("voiceover mode and text style re-assemble from the same clips", async () => {
    const before = await jobCount();
    const r = await editor.applyEditorChange(projectId, businessId, owner.id, { note: "test", voiceMode: "per_scene", style: { text_mode: "captions", size: "large" } });
    expect(r.kind).toBe("reassemble");
    await editor.reassembleForEditor(r.reassemble!.versionId, r.reassemble!.style);
    const fv = (await latestFinalVideo(projectId))!;
    expect(fv.voice_mode_used).toBe("per_scene");
    expect(fv.caption_style_used).toMatchObject({ text_mode: "captions", size: "large" });
    expect(await jobCount()).toBe(before);
    // Unchanged values change nothing.
    expect((await editor.applyEditorChange(projectId, businessId, owner.id, { note: "test", voiceMode: "per_scene" })).kind).toBe("none");
  });

  it("the voice and its mood change for this video only, re-reading the voiceover from the same clips", async () => {
    const { normalizeVideoVoice, voiceFor, VETTED_VOICES } = await import("@/lib/server/voice/settings");
    const before = await jobCount();
    const ctx0 = await editor.editorContext(projectId, businessId);
    const other = VETTED_VOICES.find((v) => v.id !== ctx0.voice.voice_id)!;
    const r = await editor.applyEditorChange(projectId, businessId, owner.id, { note: "voice", voice: { voice_id: other.id, style: "excited", speed: 1.1 } });
    expect(r.kind).toBe("reassemble");
    await editor.reassembleForEditor(r.reassemble!.versionId, r.reassemble!.style);
    const fv = (await latestFinalVideo(projectId))!;
    expect(fv.voice_used).toMatchObject({ voice_id: other.id, name: other.name, style: "excited", speed: 1.1 });
    expect(fv.voice_status).not.toBe("failed");
    expect(await jobCount()).toBe(before);
    // Excited is more lively than the business default: lower stability, more style.
    const ctx = await editor.editorContext(projectId, businessId);
    expect(ctx.voice.stability).toBeLessThan(0.5);
    expect(ctx.videoVoice).toEqual({ voice_id: other.id, style: "excited", speed: 1.1 });
    // The business voice is unchanged; other videos keep it.
    const biz = await db.one<{ voice: unknown }>("SELECT voice FROM business_profiles WHERE id = $1", [businessId]);
    expect(voiceFor(null, biz.voice).voice_id).not.toBe(other.id);
    // The same choice again changes nothing; going back to the usual voice re-reads it.
    expect((await editor.applyEditorChange(projectId, businessId, owner.id, { note: "voice", voice: { voice_id: other.id, style: "excited", speed: 1.1 } })).kind).toBe("none");
    const back = await editor.applyEditorChange(projectId, businessId, owner.id, { note: "voice", voice: null });
    expect(back.kind).toBe("reassemble");
    await editor.reassembleForEditor(back.reassemble!.versionId, back.reassemble!.style);
    expect((await latestFinalVideo(projectId))!.voice_used).toMatchObject({ voice_id: voiceFor(null, biz.voice).voice_id });
    // Bad values are dropped instead of stored.
    expect(normalizeVideoVoice({ voice_id: "nope", style: "angry", speed: 9 })).toEqual({ voice_id: null, style: null, speed: 1.15 });
    expect(normalizeVideoVoice({})).toBeNull();
  });

  it("Ask Rample understands voice requests", async () => {
    const { mockAi } = await import("@/lib/server/ai/mock");
    const { VETTED_VOICES } = await import("@/lib/server/voice/settings");
    const video = { scenes: [], caption: "", hashtags: [], text_style: {}, voice_mode: "continuous", voice: { current: { voice_id: "pNInz6obpgDQGcFmaJgB", name: "Adam", style: "natural", speed: 1 }, voices: VETTED_VOICES.map((v) => ({ voice_id: v.id, name: v.name, description: v.description })), moods: [] } };
    const plan = await mockAi.planEdit({ instruction: "Use a woman's voice and make it sound more excited, a bit faster", business: {}, assets: [], video } as never);
    expect(plan.voice?.style).toBe("excited");
    expect(plan.voice?.speed).toBe("faster");
    expect(VETTED_VOICES.find((v) => v.id === plan.voice?.voice_id)?.description).toMatch(/female/i);
    expect((await mockAi.planEdit({ instruction: "Have Liam read it", business: {}, assets: [], video } as never)).voice?.voice_id).toBe("TX3LPaxmHKxFdv7VOQHJ");
    expect(editor.voiceFromPlan({ ...plan, voice: { voice_id: null, style: "calm", speed: "slower" } }, { voice: { voice_id: "TX3LPaxmHKxFdv7VOQHJ" } })).toEqual({ voice_id: "TX3LPaxmHKxFdv7VOQHJ", style: "calm", speed: 0.9 });
  });

  it("caption edits are saved without touching the video", async () => {
    const fv = (await latestFinalVideo(projectId))!;
    const r = await editor.applyEditorChange(projectId, businessId, owner.id, { note: "test", caption: { caption: "Fresh cuts all week.", hashtags: "#barber #fresh" } });
    expect(r.kind).toBe("saved");
    const after = (await latestFinalVideo(projectId))!;
    expect(after.id).toBe(fv.id);
    expect(after.caption).toBe("Fresh cuts all week.");
  });

  it("redoing a scene re-animates that scene only, and the editor is locked meanwhile", async () => {
    const before = await jobCount();
    const oldClips = await clips();
    const r = await editor.applyEditorChange(projectId, businessId, owner.id, { note: "test", scenes: [{ scene_order: 2, redo: true }] });
    expect(r).toMatchObject({ kind: "render", rerender: [2] });
    await expect(editor.applyEditorChange(projectId, businessId, owner.id, { note: "test", scenes: [{ scene_order: 1, redo: true }] })).rejects.toThrow(/still making the last change/);
    await finish();
    expect(await jobCount()).toBe(before + 1);
    const now = await clips();
    expect(now[1]).not.toBe(oldClips[1]);
    expect(now.filter((c, i) => i !== 1)).toEqual(oldClips.filter((c, i) => i !== 1));
  });

  it("Ask Rample plans first with the cost, then applies only that", async () => {
    const pending = await editor.planEdit(projectId, businessId, owner.id, "Make the text bigger and redo scene 3");
    expect(pending.plan.text_style?.size).toBe("large");
    expect(pending.rerender.map((x) => x.scene_order)).toEqual([3]);
    expect(pending.rerender[0].cost).toBeGreaterThan(0);
    expect((await sb.getProject(projectId)).pending_edit).not.toBeNull();
    const before = await jobCount();
    const r = await editor.applyPendingEdit(projectId, businessId, owner.id);
    expect(r).toMatchObject({ kind: "render", rerender: [3] });
    await finish();
    expect(await jobCount()).toBe(before + 1);
    expect((await sb.getProject(projectId)).pending_edit).toBeNull();
    const fv = (await latestFinalVideo(projectId))!;
    expect(fv.caption_style_used).toMatchObject({ size: "large" });
  });

  it("explains an edit that breaks a rule, and keeps the video as it was", async () => {
    const fv = (await latestFinalVideo(projectId))!;
    await expect(editor.applyEditorChange(projectId, businessId, owner.id, { note: "test", scenes: [{ scene_order: 1, duration_s: 6 }] })).rejects.toThrow(/The hook lasts 6s/);
    expect((await latestFinalVideo(projectId))!.id).toBe(fv.id);
    await expect(editor.applyEditorChange(projectId, businessId, owner.id, { note: "test", scenes: [{ scene_order: 9, voiceover: "x" }] })).rejects.toThrow(/no scene 9/);
  });
});
