// "Create & post automatically" from the Create page (autopilot): a manual project whose owner
// acknowledged the heads-up posts itself once delivered; every other manual project is unchanged.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rample-autopilot-"));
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
const { prepareProject } = await import("@/lib/server/pipeline/prepare");
const social = await import("@/lib/server/pipeline/social");
const { tick } = await import("@/lib/server/jobs");
const { latestFinalVideo, restyleVideo } = await import("@/lib/server/pipeline/assemble");
const { needsYou } = await import("@/lib/server/studio");

let owner: { id: string };
let businessId: string;

function photo(name: string): Buffer {
  const f = path.join(tmp, name);
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=1600x1200:rate=1", "-frames:v", "1", f]);
  return fs.readFileSync(f);
}

/** What createVideoAction does for each button: create at once, then prepare in the background. */
async function makeVideo(autopilot: boolean): Promise<string> {
  const p = await sb.createManualProject({ businessId, actor: owner.id, prompt: "Show off the shop", deferBrief: true });
  expect(p.improved_brief).toBeNull(); // the request does no Claude work
  if (autopilot) await db.q("UPDATE projects SET autopilot = true WHERE id = $1", [p.id]);
  expect(await prepareProject(p.id, businessId, owner.id)).toBe(autopilot ? "approved" : "brief_ready");
  if (!autopilot) {
    // Edit manually instead: the owner drafts and approves the storyboard themselves.
    const v = await sb.generateStoryboard(p.id, owner.id);
    await sb.approveVersion(p.id, businessId, v.version, owner.id);
  }
  expect(await drive.driveProject(p.id, Date.now() + 10 * 60_000)).toBe(false);
  return p.id;
}

beforeAll(async () => {
  await db.getDb();
  owner = await createUser("owner@example.com", "correct horse battery");
  businessId = (await db.one<{ id: string }>("SELECT id FROM business_profiles WHERE owner_user_id = $1", [owner.id])).id;
  await db.q("UPDATE business_profiles SET name='Fresh Fades', business_type='barbershop', audience='local men', tone='confident' WHERE id=$1", [businessId]);
  for (const n of ["storefront.jpg", "sign.jpg", "interior.jpg", "chair.jpg", "products.jpg", "finished.jpg", "waiting.jpg"]) {
    await uploadPhoto({ businessId, actor: owner.id, filename: n, data: photo(n), rightsConfirmed: true, customerFace: false, consent: false });
  }
  await social.completeConnection(businessId, owner.id, "fresh_fades");
});

afterAll(async () => {
  await db.resetDbForTests();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("Create & post automatically", () => {
  it("is off for existing and manual projects: a finished manual video waits for the owner", async () => {
    const id = await makeVideo(false);
    expect((await sb.getProject(id)).autopilot).toBe(false);
    const fv = (await latestFinalVideo(id))!;
    expect(fv.technical_check_status).toBe("passed");
    expect(fv.publish_state).toBe("not_posted");
    expect(await db.q("SELECT 1 FROM publish_jobs WHERE final_video_id = $1", [fv.id])).toHaveLength(0);
  });

  it("posts an acknowledged project after the usual final checks, once", async () => {
    const id = await makeVideo(true);
    const fv = (await latestFinalVideo(id))!;
    expect(fv.publish_state).toBe("approved");
    const job = await db.one<{ status: string; is_ai_generated: boolean }>("SELECT status, is_ai_generated FROM publish_jobs WHERE final_video_id = $1", [fv.id]);
    expect(job.is_ai_generated).toBe(true);
    for (let i = 0; i < 10 && (await latestFinalVideo(id))!.publish_state !== "posted"; i++) await tick();
    expect((await latestFinalVideo(id))!.publish_state).toBe("posted");
    // A later re-assembly of the same project never posts a second time.
    await db.q("UPDATE final_videos SET publish_state = 'not_posted' WHERE id = $1", [fv.id]);
    const again = await restyleVideo(id, businessId, owner.id, { text_mode: "captions" });
    expect(await db.q("SELECT 1 FROM publish_jobs WHERE final_video_id = $1", [again.id])).toHaveLength(0);
  });

  it("Let me watch it first: made without stopping, then waits for the owner and shows on Home", async () => {
    const p = await sb.createManualProject({ businessId, actor: owner.id, prompt: "Show off the shop", deferBrief: true });
    await db.q("UPDATE projects SET autopilot = true, autopilot_post = false WHERE id = $1", [p.id]);
    expect(await prepareProject(p.id, businessId, owner.id)).toBe("approved");
    expect(await drive.driveProject(p.id, Date.now() + 10 * 60_000)).toBe(false);
    const fv = (await latestFinalVideo(p.id))!;
    expect(fv.technical_check_status).toBe("passed");
    expect(fv.publish_state).toBe("not_posted");
    expect(await db.q("SELECT 1 FROM publish_jobs WHERE final_video_id = $1", [fv.id])).toHaveLength(0);
    const waiting = await needsYou(businessId);
    expect(waiting.find((w) => w.projectId === p.id)?.kind).toBe("ready");
    // A plan waiting for approval is listed too; a posted video is not.
    const plan = await sb.createManualProject({ businessId, actor: owner.id, prompt: "Show the chairs" });
    await sb.generateStoryboard(plan.id, owner.id);
    const after = await needsYou(businessId);
    expect(after.find((w) => w.projectId === plan.id)?.kind).toBe("plan");
    const posted = await db.q<{ project_id: string }>("SELECT project_id FROM final_videos WHERE publish_state = 'posted'");
    for (const r of posted) expect(after.some((w) => w.projectId === r.project_id)).toBe(false);
  });

  it("stores a background failure for the project page, and Try again resumes it", async () => {
    const p = await sb.createManualProject({ businessId, actor: owner.id, prompt: "Show off the shop", deferBrief: true });
    await db.q("UPDATE projects SET autopilot = true WHERE id = $1", [p.id]);
    // Make the storyboard step fail: every photo is disabled, so there is nothing to build shots from.
    await sb.improveBrief(p.id);
    await db.q("UPDATE assets SET disabled = true WHERE business_id = $1", [businessId]);
    expect(await prepareProject(p.id, businessId, owner.id)).toBe("failed");
    const failed = await sb.getProject(p.id);
    expect(failed.failure_reason).toMatch(/could not finish this one automatically\. Nothing was rendered/);
    expect(await db.q("SELECT 1 FROM render_jobs WHERE project_id = $1", [p.id])).toHaveLength(0);
    await db.q("UPDATE assets SET disabled = false WHERE business_id = $1", [businessId]);
    expect(await prepareProject(p.id, businessId, owner.id)).toBe("approved");
    const ok = await sb.getProject(p.id);
    expect(ok.failure_reason).toBeNull();
    expect(["rendering", "approved"]).toContain((await db.one<{ state: string }>("SELECT state FROM storyboard_versions WHERE project_id = $1", [p.id])).state);
    expect(await prepareProject(p.id, businessId, owner.id)).toBe("approved"); // safe to run twice
    expect(await prepareProject("proj_missing", businessId, owner.id)).toBe("gone");
  });

  it("saves a shot's new duration, and rejects an impossible one with the reason", async () => {
    const p = await sb.createManualProject({ businessId, actor: owner.id, prompt: "Show off the shop" });
    const v1 = await sb.generateStoryboard(p.id, owner.id);
    const scenes = await sb.getScenes(v1.id);
    const second = scenes[1];
    const v2 = await sb.reviseInline(p.id, businessId, owner.id, [{ scene_order: 2, duration_s: 4.5, voiceover: "Fresh cuts all week." }]);
    expect(v2.version).toBe(v1.version + 1);
    const saved = (await sb.getScenes(v2.id)).find((s) => s.scene_order === 2)!;
    expect(Number(saved.duration_s)).toBe(4.5);
    expect(saved.voiceover).toBe("Fresh cuts all week.");
    expect(second.id).not.toBe(saved.id);
    // The hook may last at most 3 s; a long voiceover does not fit a 1 s shot.
    await expect(sb.reviseInline(p.id, businessId, owner.id, [{ scene_order: 1, duration_s: 5 }])).rejects.toThrow(/The hook lasts 5s/);
    // A separate line per scene must fit its scene; a continuous voiceover only has to fit the video.
    await db.q("UPDATE projects SET voice_mode = 'per_scene' WHERE id = $1", [p.id]);
    await expect(sb.reviseInline(p.id, businessId, owner.id, [{ scene_order: 2, duration_s: 1, voiceover: "one two three four five six seven eight nine ten" }])).rejects.toThrow(/Scene 2 voiceover has 10 words/);
    await db.q("UPDATE projects SET voice_mode = 'continuous' WHERE id = $1", [p.id]);
    await expect(sb.reviseInline(p.id, businessId, owner.id, [{ scene_order: 2, voiceover: Array.from({ length: 60 }, (_, i) => `word${i}`).join(" ") }])).rejects.toThrow(/The voiceover has \d+ words/);
    expect((await sb.getProject(p.id)).current_version).toBe(v2.version); // nothing half-saved
    const v3 = await sb.reviseInline(p.id, businessId, owner.id, [{ scene_order: 2, duration_s: 1, voiceover: "one two three four five six seven eight nine ten" }]);
    expect(v3.version).toBe(v2.version + 1);
  });
});
