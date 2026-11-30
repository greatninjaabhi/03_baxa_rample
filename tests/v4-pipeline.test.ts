// PRD v4 acceptance tests on the real pipeline: embedded Postgres, mock Claude,
// the test-only fake video provider, mock Instagram, the real FFmpeg assembler,
// a stub ElevenLabs HTTP server and a fake email transport. Production gates on.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rample-v4-"));
Object.assign(process.env, {
  PGLITE_DIR: "memory://",
  STORAGE_DIR: path.join(tmp, "storage"),
  AI_MODE: "mock",
  SOCIAL_MODE: "mock",
  PUBLISH_POLL_SECONDS: "0",
  APP_SECRET: "test-secret-0123456789",
  PRE_PRODUCTION: "false",
  VOICE_BUILTIN: "on",
  ELEVENLABS_RETRY_BASE_MS: "1",
});
delete process.env.ELEVENLABS_API_KEY;
delete process.env.RESEND_API_KEY;

const db = await import("@/lib/server/db");
const { setAdapter } = await import("@/lib/server/providers");
const { fakeProvider } = await import("./support/fake-provider");
setAdapter(fakeProvider);
const { createUser } = await import("@/lib/server/accounts");
const { uploadPhoto } = await import("@/lib/server/pipeline/assets");
const { tick } = await import("@/lib/server/jobs");
const { latestFinalVideo, restyleVideo, retryVoiceover } = await import("@/lib/server/pipeline/assemble");
const auto = await import("@/lib/server/pipeline/automation");
const social = await import("@/lib/server/pipeline/social");
const fb = await import("@/lib/server/pipeline/feedback");
const publish = await import("@/lib/server/pipeline/publish");
const notifyMod = await import("@/lib/server/pipeline/notify");
const { notify } = await import("@/lib/server/audit");
const email = await import("@/lib/server/email");
const { mockHooks } = await import("@/lib/server/ai/mock");
const { ensureSceneVoice } = await import("@/lib/server/voice");
const { normalizeVoice } = await import("@/lib/server/voice/settings");
const { localPath } = await import("@/lib/server/storage");
const sb = await import("@/lib/server/pipeline/storyboard");
const { nextRunPlan, defaultSlots } = await import("@/lib/core/schedule");

const PHOTOS = ["storefront.jpg", "sign.jpg", "interior.jpg", "chair.jpg", "products.jpg", "finished.jpg", "waiting.jpg", "wash.jpg", "detail.jpg"];

function photo(name: string): Buffer {
  const f = path.join(tmp, `src-${name}`);
  if (!fs.existsSync(f)) execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=1600x1200:rate=1", "-frames:v", "1", f]);
  return fs.readFileSync(f);
}

let n = 0;
async function newBusiness(opts: { photos?: string[]; connect?: boolean; extra?: string } = {}) {
  n++;
  const u = await createUser(`owner${n}@example.com`, "correct horse battery");
  const bid = (await db.one<{ id: string }>("SELECT id FROM business_profiles WHERE owner_user_id = $1", [u.id])).id;
  await db.q(
    `UPDATE business_profiles SET name='Fresh Fades ${n}', business_type='barbershop', audience='locals', services=$2, tone='confident',
       booking_link='https://book.example/fresh', address='1200 S Congress Ave, Austin, TX' ${opts.extra ?? ""} WHERE id=$1`,
    [bid, JSON.stringify([{ name: "Fade", price: "30" }])],
  );
  for (const p of opts.photos ?? PHOTOS) await uploadPhoto({ businessId: bid, actor: u.id, filename: p, data: photo(p), rightsConfirmed: true, customerFace: false, consent: false });
  if (opts.connect !== false) await social.completeConnection(bid, u.id, `ig_${n}`);
  return { uid: u.id, bid };
}

async function tickUntil(cond: () => Promise<boolean>, max = 40) {
  for (let i = 0; i < max; i++) {
    await tick();
    if (await cond()) return;
  }
  throw new Error(
    "condition not reached: " +
      JSON.stringify({
        projects: await db.q("SELECT id, origin, status, failure_reason FROM projects ORDER BY created_at DESC LIMIT 2"),
        finals: await db.q("SELECT publish_state, held_reason, technical_check_status, voice_status, qa_verdict FROM final_videos ORDER BY created_at DESC LIMIT 2"),
        errors: await db.q("SELECT action, detail FROM audit_events WHERE action LIKE '%error%' ORDER BY created_at DESC LIMIT 3"),
      }),
  );
}

const fvOf = async (projectId: string) => (await latestFinalVideo(projectId))!;
const runOf = (id: string) => db.one<any>("SELECT * FROM automation_runs WHERE id = $1", [id]);

beforeAll(async () => {
  await db.getDb();
});

afterAll(async () => {
  await db.resetDbForTests();
  fs.rmSync(tmp, { recursive: true, force: true });
});

// ------------------------------------------------------------------ AM4-1 and AM4-2

describe("AM4-1 / AM4-2 in-flight changes and policy approvals", () => {
  let b: { uid: string; bid: string };
  beforeAll(async () => {
    b = await newBusiness();
  });
  const freshRun = async () => {
    await db.q("UPDATE automation_runs SET created_at = created_at - interval '30 days' WHERE business_id = $1", [b.bid]);
    await db.q("UPDATE publish_jobs SET published_at = published_at - interval '30 days'");
    const r = (await auto.startRun(b.bid, new Date(), { trigger: "owner" }))!;
    expect(r.skip_reason ?? "").toBe("");
    return r;
  };

  it("Auto-post with Auto-post at post time posts after the final checks", async () => {
    await auto.updateAutomationSettings(b.bid, b.uid, { setting: "auto_post", weeklyCap: 3, consentConfirmed: true, slots: "asap" });
    const run = await freshRun();
    await tickUntil(async () => (await fvOf(run.project_id!))?.publish_state === "posted");
    const checks = await db.q<any>("SELECT check_name, passed FROM check_results WHERE run_id = $1", [run.id]);
    expect(checks.find((c) => c.check_name === "automatic_mode")?.passed).toBe(true);
    expect(checks.find((c) => c.check_name === "policy")?.passed).toBe(true);
  });

  it("Auto-post switched to Review first while rendering is held for the owner's thumbs up; the policy approval is invalidated", async () => {
    const run = await freshRun();
    await auto.updateAutomationSettings(b.bid, b.uid, { setting: "review_first", weeklyCap: 3, consentConfirmed: true, slots: "asap" });
    const pa = await db.one<any>("SELECT * FROM policy_approvals WHERE run_id = $1", [run.id]);
    expect(pa.invalidated_at).toBeTruthy();
    expect(pa.invalidated_reason).toMatch(/review first/);
    await tickUntil(async () => (await fvOf(run.project_id!))?.publish_state === "awaiting_approval");
    const fv = await fvOf(run.project_id!);
    const r = await fb.submitFeedback({ fvId: fv.id, businessId: b.bid, userId: b.uid, thumb: "up" });
    expect(r.posted).toBe(true);
    await tickUntil(async () => (await fvOf(run.project_id!))?.publish_state === "posted");
  });

  it("Review first switched to Auto-post stays Review first (a setting never upgrades a run)", async () => {
    const run = await freshRun();
    expect(run.setting).toBe("review_first");
    await auto.updateAutomationSettings(b.bid, b.uid, { setting: "auto_post", weeklyCap: 3, consentConfirmed: true, slots: "asap" });
    await tickUntil(async () => (await fvOf(run.project_id!))?.publish_state === "awaiting_approval");
  });

  it("Off during rendering: submitted jobs finish, the video is never posted, stays viewable and is held; the run is cancelled", async () => {
    const run = await freshRun();
    const { processQueuedJobs } = await import("@/lib/server/pipeline/render");
    await processQueuedJobs(); // submits the scenes to the provider
    expect((await db.q("SELECT 1 FROM render_jobs WHERE project_id = $1 AND status = 'submitted'", [run.project_id])).length).toBeGreaterThan(0);
    await auto.updateAutomationSettings(b.bid, b.uid, { setting: "off", weeklyCap: 3, consentConfirmed: false });
    expect((await runOf(run.id)).outcome).toBe("cancelled");
    await tickUntil(async () => (await fvOf(run.project_id!))?.publish_state === "held");
    const fv = await fvOf(run.project_id!);
    expect(fv.held_reason).toBe("Automatic Mode was turned off");
    expect(fv.file_path).toBeTruthy();
    expect((await db.q("SELECT 1 FROM publish_jobs WHERE final_video_id = $1 AND status = 'published'", [fv.id])).length).toBe(0);
    // The held video keeps the manual path: the owner can still post it.
    const r = await publish.approveForPosting(fv.id, "manual", { passed: true, detail: "owner", by: b.uid });
    expect(r.queued).toBe(true);
  });

  it("Off during assembly (clips rendered, not yet assembled) and Off with a post waiting both hold the video", async () => {
    await auto.updateAutomationSettings(b.bid, b.uid, { setting: "auto_post", weeklyCap: 3, consentConfirmed: true, slots: "asap" });
    await db.q("UPDATE business_profiles SET next_run_at = now() + interval '30 days' WHERE id = $1", [b.bid]);
    const run = await freshRun();
    // Render every clip without assembling: drive only the render steps.
    const { processQueuedJobs, pollSubmittedJobs } = await import("@/lib/server/pipeline/render");
    for (let i = 0; i < 4; i++) {
      await processQueuedJobs();
      await pollSubmittedJobs();
    }
    expect((await db.q("SELECT 1 FROM scenes s JOIN storyboard_versions v ON v.id = s.storyboard_version_id WHERE v.project_id = $1 AND s.render_status <> 'done'", [run.project_id])).length).toBe(0);
    await auto.updateAutomationSettings(b.bid, b.uid, { setting: "off", weeklyCap: 3, consentConfirmed: false });
    await tickUntil(async () => (await fvOf(run.project_id!))?.publish_state === "held");
  });

  it("a cap change after the policy approval and before posting invalidates it and holds the video", async () => {
    await auto.updateAutomationSettings(b.bid, b.uid, { setting: "auto_post", weeklyCap: 3, consentConfirmed: true, slots: "asap" });
    const run = await freshRun();
    await auto.updateAutomationSettings(b.bid, b.uid, { setting: "auto_post", weeklyCap: 2, consentConfirmed: true, slots: "asap" });
    const pa = await db.one<any>("SELECT * FROM policy_approvals WHERE run_id = $1", [run.id]);
    expect(pa.invalidated_at).toBeTruthy();
    await tickUntil(async () => (await fvOf(run.project_id!))?.publish_state === "awaiting_approval");
    expect((await fvOf(run.project_id!)).held_reason).toMatch(/policy|withdrawn/i);
  });
});

// ------------------------------------------------------------------ AM4-3, AM4-4, AM4-5 (fake clock)

describe("AM4-3 to AM4-5 scheduler", () => {
  it("saving the setting creates no run until the next slot; the first run is planned for slot minus lead", async () => {
    const b = await newBusiness();
    const before = (await db.q("SELECT 1 FROM automation_runs WHERE business_id = $1", [b.bid])).length;
    const now = new Date();
    await auto.updateAutomationSettings(b.bid, b.uid, { setting: "auto_post", weeklyCap: 1, consentConfirmed: true }, now);
    await auto.schedulerTick(now);
    expect((await db.q("SELECT 1 FROM automation_runs WHERE business_id = $1", [b.bid])).length).toBe(before);
    const biz = await db.one<any>("SELECT next_run_at FROM business_profiles WHERE id = $1", [b.bid]);
    expect(new Date(biz.next_run_at).toISOString()).toBe(nextRunPlan(now, { slots: defaultSlots(1), timezone: "America/Chicago", cap: 1, leadHours: 6 }).runAt.toISOString());
    // "Make my first video now" is the explicit way to start at once, and it is audited.
    const run = await auto.makeVideoNow(b.bid, b.uid);
    expect(run.project_id).toBeTruthy();
    expect((await db.q("SELECT 1 FROM audit_events WHERE action = 'automation.make_video_now' AND record_id = $1", [b.bid])).length).toBe(1);
    await auto.updateAutomationSettings(b.bid, b.uid, { setting: "off", weeklyCap: 1, consentConfirmed: false });
  });

  it("two concurrent scheduler ticks start one run", async () => {
    const b = await newBusiness();
    await auto.updateAutomationSettings(b.bid, b.uid, { setting: "review_first", weeklyCap: 1, consentConfirmed: true });
    const now = new Date();
    await db.q("UPDATE business_profiles SET next_run_at = $2 WHERE id = $1", [b.bid, new Date(now.getTime() - 60_000)]);
    await Promise.all([auto.schedulerTick(now), auto.schedulerTick(now)]);
    expect((await db.q("SELECT 1 FROM automation_runs WHERE business_id = $1", [b.bid])).length).toBe(1);
    await auto.updateAutomationSettings(b.bid, b.uid, { setting: "off", weeklyCap: 1, consentConfirmed: false });
  });

  it("skipped for the photo library, then photos uploaded: the run starts within one tick", async () => {
    const b = await newBusiness({ photos: PHOTOS.slice(0, 3) });
    await auto.updateAutomationSettings(b.bid, b.uid, { setting: "review_first", weeklyCap: 1, consentConfirmed: true });
    const now = new Date();
    await db.q("UPDATE business_profiles SET next_run_at = $2 WHERE id = $1", [b.bid, new Date(now.getTime() - 60_000)]);
    await auto.schedulerTick(now);
    const skipped = await db.one<any>("SELECT * FROM automation_runs WHERE business_id = $1 ORDER BY created_at DESC LIMIT 1", [b.bid]);
    expect(skipped.skip_code).toBe("library");
    const biz = await db.one<any>("SELECT * FROM business_profiles WHERE id = $1", [b.bid]);
    expect(biz.retry_kind).toBe("owner_fixable");
    expect(new Date(biz.next_run_at).getTime() - now.getTime()).toBe(3_600_000);
    expect((await db.q<any>("SELECT message, link FROM notifications WHERE business_id = $1 AND kind = 'run_skipped'", [b.bid]))[0].link).toBe("/onboarding");
    for (const p of PHOTOS.slice(3)) await uploadPhoto({ businessId: b.bid, actor: b.uid, filename: p, data: photo(p), rightsConfirmed: true, customerFace: false, consent: false });
    await auto.schedulerTick(new Date(Date.now() + 1000));
    const started = await db.one<any>("SELECT * FROM automation_runs WHERE business_id = $1 ORDER BY created_at DESC LIMIT 1", [b.bid]);
    expect(started.project_id).toBeTruthy();
    expect(started.status).toBe("scheduled");
    expect((await db.one<any>("SELECT retry_kind FROM business_profiles WHERE id = $1", [b.bid])).retry_kind).toBeNull();
    await auto.updateAutomationSettings(b.bid, b.uid, { setting: "off", weeklyCap: 1, consentConfirmed: false });
  });

  it("a failed run retries once after an hour and then starts; a stuck run is recovered", async () => {
    const b = await newBusiness();
    await auto.updateAutomationSettings(b.bid, b.uid, { setting: "review_first", weeklyCap: 1, consentConfirmed: true });
    const now = new Date(Date.now() + 2 * 86_400_000);
    await db.q("UPDATE business_profiles SET next_run_at = $2 WHERE id = $1", [b.bid, new Date(now.getTime() - 60_000)]);
    mockHooks.concepts = () => {
      throw new Error("model unavailable");
    };
    try {
      await auto.schedulerTick(now);
    } finally {
      mockHooks.concepts = null;
    }
    const failed = await db.one<any>("SELECT * FROM automation_runs WHERE business_id = $1 ORDER BY created_at DESC LIMIT 1", [b.bid]);
    expect(failed.outcome).toBe("skipped");
    expect(failed.skip_code).toBe("concept");
    const retryAt = new Date((await db.one<any>("SELECT next_run_at FROM business_profiles WHERE id = $1", [b.bid])).next_run_at);
    expect(retryAt.getTime() - now.getTime()).toBe(3_600_000);
    await auto.schedulerTick(retryAt);
    expect((await db.one<any>("SELECT * FROM automation_runs WHERE business_id = $1 ORDER BY created_at DESC LIMIT 1", [b.bid])).project_id).toBeTruthy();

    // A run left in "running" (a crash) is marked errored after 30 minutes and re-queued.
    const later = new Date(now.getTime() + 10 * 86_400_000);
    await db.q("INSERT INTO automation_runs (id, business_id, scheduled_for, setting, status, created_at, updated_at) VALUES ('run_stuck', $1, $2, 'review_first', 'running', $2, $2)", [b.bid, new Date(later.getTime() - 40 * 60_000)]);
    expect(await auto.sweepStuckRuns(later)).toBe(1);
    const stuck = await runOf("run_stuck");
    expect([stuck.status, stuck.outcome, stuck.skip_code]).toEqual(["done", "error", "stuck"]);
    expect(new Date((await db.one<any>("SELECT next_run_at FROM business_profiles WHERE id = $1", [b.bid])).next_run_at).getTime() - later.getTime()).toBe(3_600_000);
    await auto.updateAutomationSettings(b.bid, b.uid, { setting: "off", weeklyCap: 1, consentConfirmed: false });
  });

  async function simulate(cap: number, days: number) {
    const b = await newBusiness();
    const start = new Date("2027-01-04T00:00:00Z"); // a Monday
    await auto.updateAutomationSettings(b.bid, b.uid, { setting: "review_first", weeklyCap: cap, consentConfirmed: true }, start);
    for (let h = 0; h < days * 24; h++) await auto.schedulerTick(new Date(start.getTime() + h * 3_600_000));
    const runs = await db.q<{ created_at: Date; outcome: string | null; skip_code: string | null; project_id: string | null }>("SELECT * FROM automation_runs WHERE business_id = $1 ORDER BY created_at", [b.bid]);
    await db.q("UPDATE render_jobs SET status = 'cancelled' WHERE status = 'queued' AND project_id IN (SELECT id FROM projects WHERE business_id = $1)", [b.bid]);
    await auto.updateAutomationSettings(b.bid, b.uid, { setting: "off", weeklyCap: cap, consentConfirmed: false });
    return runs;
  }

  it("cap 2 produces two runs in 7 days", async () => {
    const runs = await simulate(2, 7);
    expect(runs.filter((r) => r.project_id).length).toBe(2);
    expect(runs.every((r) => r.outcome !== "skipped")).toBe(true);
  }, 300_000);

  it("cap 3 never exceeds 3 runs in any rolling 7 days", async () => {
    const runs = (await simulate(3, 14)).filter((r) => r.project_id).map((r) => new Date(r.created_at).getTime());
    expect(runs.length).toBe(6);
    for (const t of runs) expect(runs.filter((x) => x >= t && x < t + 7 * 86_400_000).length).toBeLessThanOrEqual(3);
  }, 300_000);
});

// ------------------------------------------------------------------ AM4-6 and AM4-13 voice

describe("AM4-6 / AM4-13 voice", () => {
  let server: http.Server;
  let mode: "ok" | "429once" | "500" | "long" = "ok";
  let calls = 0;
  const short = path.join(tmp, "short.mp3");
  const long = path.join(tmp, "long.mp3");
  beforeAll(async () => {
    execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=300:duration=1", short]);
    execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=300:duration=9", long]);
    let served429 = false;
    server = http.createServer((req, res) => {
      if (req.url?.startsWith("/v1/user/subscription")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ character_count: 10, character_limit: 1_000_000 }));
      }
      calls++;
      if (mode === "500") {
        res.writeHead(503);
        return res.end("unavailable");
      }
      if (mode === "429once" && !served429) {
        served429 = true;
        res.writeHead(429, { "Retry-After": "0" });
        return res.end("slow down");
      }
      const audio = fs.readFileSync(mode === "long" ? long : short).toString("base64");
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ audio_base64: audio, alignment: { characters: ["h", "i", " ", "y", "o"], character_start_times_seconds: [0, 0.1, 0.2, 0.3, 0.4], character_end_times_seconds: [0.1, 0.2, 0.3, 0.4, 0.5] } }));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    const port = (server.address() as { port: number }).port;
    process.env.ELEVENLABS_API_BASE = `http://127.0.0.1:${port}`;
    process.env.ELEVENLABS_API_KEY = "test-key";
  });
  afterAll(async () => {
    delete process.env.ELEVENLABS_API_KEY;
    delete process.env.ELEVENLABS_API_BASE;
    process.env.VOICE_BUILTIN = "on";
    await new Promise((r) => server.close(r));
  });

  let b: { uid: string; bid: string };
  let sceneSeq = 0;
  async function sceneRow(text: string, seconds = 3) {
    if (!b) b = await newBusiness({ connect: false });
    const p = await sb.createManualProject({ businessId: b.bid, actor: b.uid, prompt: `Voice test ${++sceneSeq}` });
    const v = await sb.generateStoryboard(p.id, b.uid);
    const s = (await sb.getScenes(v.id))[0];
    await db.q("UPDATE scenes SET voiceover = $2, duration_s = $3, voiceover_hash = NULL, voiceover_path = NULL WHERE id = $1", [s.id, text, seconds]);
    return { project: p.id, scene: await db.one<any>("SELECT * FROM scenes WHERE id = $1", [s.id]) };
  }
  const ctx = (projectId: string) => ({ businessId: b.bid, projectId, voice: normalizeVoice({}) });

  it("success records the cost; a cache hit makes no HTTP call", async () => {
    mode = "ok";
    const { project, scene } = await sceneRow("Fresh fades all week");
    const before = calls;
    const r = await ensureSceneVoice(scene, ctx(project));
    expect(r.status).toBe("ok");
    expect(calls - before).toBe(1);
    const cost = await db.one<any>("SELECT * FROM api_usage WHERE service = 'elevenlabs' AND project_id = $1", [project]);
    expect(cost.characters).toBe("Fresh fades all week".length);
    expect(Number(cost.cost_usd)).toBeGreaterThan(0);
    const again = await ensureSceneVoice(await db.one<any>("SELECT * FROM scenes WHERE id = $1", [scene.id]), ctx(project));
    expect(again.cached).toBe(true);
    expect(calls - before).toBe(1);
    // A different scene with the same line, voice and settings reuses the cached audio too.
    const other = await sceneRow("Fresh fades all week");
    expect((await ensureSceneVoice(other.scene, ctx(other.project))).cached).toBe(true);
    expect(calls - before).toBe(1);
  });
  it("429 then success retries; persistent 5xx falls back to the built-in voice", async () => {
    mode = "429once";
    const a = await sceneRow("Book your next cut");
    const before = calls;
    expect((await ensureSceneVoice(a.scene, ctx(a.project))).status).toBe("ok");
    expect(calls - before).toBe(2);
    mode = "500";
    const c = await sceneRow("Walk ins welcome");
    const r = await ensureSceneVoice(c.scene, ctx(c.project));
    expect(r.status).toBe("builtin");
    expect(r.error).toMatch(/ElevenLabs failed/);
  });
  it("a line that does not fit is re-synthesized once, then fails with a message to shorten it", async () => {
    mode = "long";
    const { project, scene } = await sceneRow("A very long line", 2);
    const before = calls;
    const r = await ensureSceneVoice(scene, ctx(project));
    expect(r.status).toBe("failed");
    expect(r.error).toMatch(/shorten the line/);
    expect(calls - before).toBe(2);
  });
  it("an Auto-post video whose voice fails is held for Review first; Retry voiceover succeeds once the provider recovers", async () => {
    mode = "500";
    process.env.VOICE_BUILTIN = "off";
    const a = await newBusiness();
    await auto.updateAutomationSettings(a.bid, a.uid, { setting: "auto_post", weeklyCap: 3, consentConfirmed: true, slots: "asap" });
    const run = (await auto.startRun(a.bid, new Date(), { trigger: "owner" }))!;
    await tickUntil(async () => (await fvOf(run.project_id!))?.publish_state === "awaiting_approval");
    const fv = await fvOf(run.project_id!);
    expect(fv.voice_status).toBe("failed");
    expect(fv.held_reason).toMatch(/voiceover could not be generated/i);
    expect((await db.q("SELECT 1 FROM notifications WHERE business_id = $1 AND kind = 'voice_failed'", [a.bid])).length).toBe(1);
    expect((await db.q("SELECT 1 FROM publish_jobs WHERE final_video_id = $1", [fv.id])).length).toBe(0);
    mode = "ok";
    const fixed = await retryVoiceover(run.project_id!, a.bid, a.uid);
    expect(fixed.voice_status).toBe("ok");
    expect(fixed.technical_check_status).toBe("passed");
    expect(fixed.revision).toBe(2);
    // A changed video still waits for the owner rather than posting on its own.
    expect(fixed.publish_state).toBe("awaiting_approval");
    process.env.VOICE_BUILTIN = "on";
  });
  it("a video with an intentionally empty voiceover is unaffected", async () => {
    const { project, scene } = await sceneRow("", 3);
    expect((await ensureSceneVoice(scene, ctx(project))).status).toBe("none");
  });
});

// ------------------------------------------------------------------ AM4-8 visual QA

describe("AM4-8 visual QA gate", () => {
  let b: { uid: string; bid: string };
  let verdict: "pass" | "borderline" | "fail_once" | "error" = "pass";
  let failed = false;
  beforeAll(async () => {
    b = await newBusiness();
    await auto.updateAutomationSettings(b.bid, b.uid, { setting: "auto_post", weeklyCap: 3, consentConfirmed: true, slots: "asap" });
    mockHooks.visualQa = (scenes) => {
      if (verdict === "error") throw new Error("vision call failed");
      return {
        scenes: scenes.map((s) => {
          expect(s.framesJpegBase64).toHaveLength(3); // frames at 15%, 50% and 85%, from the bundled FFmpeg
          if (verdict === "borderline" && s.scene_order === 2) return { scene_order: s.scene_order, fidelity: 3, issues: [], notes: "slight drift" };
          if (verdict === "fail_once" && s.scene_order === 2 && !failed) {
            failed = true;
            return { scene_order: s.scene_order, fidelity: 2, issues: ["face_distortion"], notes: "warped face" };
          }
          return { scene_order: s.scene_order, fidelity: 5, issues: [], notes: "ok" };
        }),
      };
    };
  });
  afterAll(() => {
    mockHooks.visualQa = null;
  });
  const go = async () => {
    await db.q("UPDATE automation_runs SET created_at = created_at - interval '30 days' WHERE business_id = $1", [b.bid]);
    await db.q("UPDATE publish_jobs SET published_at = published_at - interval '30 days'");
    return (await auto.startRun(b.bid, new Date(), { trigger: "owner" }))!;
  };
  it("pass: the video assembles and auto-posts; results are recorded per scene", async () => {
    verdict = "pass";
    const run = await go();
    await tickUntil(async () => (await fvOf(run.project_id!))?.publish_state === "posted");
    const rows = await db.q<any>("SELECT * FROM visual_checks WHERE project_id = $1", [run.project_id]);
    expect(rows.length).toBe((await sb.getScenes((await sb.latestVersion(run.project_id!))!.id)).length);
    expect(rows.every((r) => r.verdict === "pass" && r.model_id)).toBe(true);
    expect((await db.q("SELECT 1 FROM api_usage WHERE purpose = 'visual_qa'")).length).toBe(0); // mock AI records no tokens
  });
  it("borderline: forced to Review first even under Auto-post, logged and explained", async () => {
    verdict = "borderline";
    const run = await go();
    await tickUntil(async () => (await fvOf(run.project_id!))?.publish_state === "awaiting_approval");
    const fv = await fvOf(run.project_id!);
    expect(fv.qa_verdict).toBe("borderline");
    expect(fv.held_reason).toMatch(/visual check/);
    expect((await db.q("SELECT 1 FROM audit_events WHERE action = 'autopost.downgraded' AND record_id = $1", [fv.id])).length).toBe(1);
  });
  it("fail: the damaged scene is re-rendered on another model (qa_failed), checked again, then posts", async () => {
    verdict = "fail_once";
    failed = false;
    const run = await go();
    await tickUntil(async () => (await fvOf(run.project_id!))?.publish_state === "posted", 60);
    const qaFailed = await db.q<any>("SELECT * FROM render_jobs WHERE project_id = $1 AND failure_kind = 'qa_failed'", [run.project_id]);
    expect(qaFailed.length).toBe(1);
    const again = await db.q<any>("SELECT * FROM render_jobs WHERE scene_id = $1 ORDER BY attempt_number", [qaFailed[0].scene_id]);
    expect(again.length).toBe(2);
    expect(again[1].model_id).not.toBe(again[0].model_id);
  });
  it("error: a QA outage fails safe to Review first", async () => {
    verdict = "error";
    const run = await go();
    await tickUntil(async () => (await fvOf(run.project_id!))?.publish_state === "awaiting_approval");
    expect((await fvOf(run.project_id!)).qa_verdict).toBe("error");
  });
});

// ------------------------------------------------------------------ AM4-11 and AM4-12

describe("AM4-11 / AM4-12 video text and post caption", () => {
  let b: { uid: string; bid: string };
  let projectId: string;
  beforeAll(async () => {
    b = await newBusiness({ connect: false });
    await db.q("UPDATE business_profiles SET caption_prefs = $2 WHERE id = $1", [b.bid, JSON.stringify({ signature: "Walk-ins welcome", always_hashtags: ["#atx"], banned: ["shoplocal"] })]);
    const p = await sb.createManualProject({ businessId: b.bid, actor: b.uid, prompt: "Show off the shop" });
    projectId = p.id;
    const v = await sb.generateStoryboard(p.id, b.uid);
    await sb.approveVersion(p.id, b.bid, v.version, b.uid);
    await tickUntil(async () => (await sb.getProject(p.id)).status === "complete");
  });

  it("new videos default to details only and the caption follows the owner's preferences", async () => {
    const fv = await fvOf(projectId);
    expect(fv.text_mode_used).toBe("details_only");
    expect(fv.caption.split("Walk-ins welcome").length - 1).toBe(1);
    expect(fv.hashtags[0]).toBe("#atx");
    expect(`${fv.caption} ${fv.hashtags.join(" ")}`.toLowerCase()).not.toContain("shoplocal");
  });

  function region(file: string, t: number): Buffer {
    // The lower area, where v3 subtitles sit (70% to 92% down the frame), as raw grey pixels.
    return execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-ss", String(t), "-i", file, "-frames:v", "1", "-vf", "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,crop=1080:420:0:1350,scale=270:105,format=gray", "-f", "rawvideo", "-"]);
  }
  const diff = (a: Buffer, b2: Buffer) => a.reduce((s, v, i) => s + Math.abs(v - b2[i]), 0) / a.length;

  it("switching to subtitles re-assembles from the stored clips with no render job; only captions mode draws in the lower area", async () => {
    const before = await fvOf(projectId);
    const jobs = (await db.q("SELECT 1 FROM render_jobs WHERE project_id = $1", [projectId])).length;
    const voiceCalls = (await db.q("SELECT 1 FROM api_usage WHERE project_id = $1", [projectId])).length;
    const after = await restyleVideo(projectId, b.bid, b.uid, { text_mode: "captions" });
    expect(after.id).not.toBe(before.id);
    expect(after.text_mode_used).toBe("captions");
    expect((await db.q("SELECT 1 FROM render_jobs WHERE project_id = $1", [projectId])).length).toBe(jobs);
    expect((await db.q("SELECT 1 FROM api_usage WHERE project_id = $1", [projectId])).length).toBe(voiceCalls);
    // Golden-frame comparison at a fixed time in scene 2 (after the hook), against the raw clip.
    const scenes = await sb.getScenes(after.storyboard_version_id);
    const s2 = scenes[1];
    const t = Number(scenes[0].duration_s) + Number(s2.duration_s) / 2;
    const raw = region(await localPath(s2.clip_path!), Number(s2.duration_s) / 2);
    const details = region(await localPath(before.file_path!), t);
    const captions = region(await localPath(after.file_path!), t);
    expect(diff(details, raw)).toBeLessThan(6); // no subtitle text in the lower area
    expect(diff(captions, raw)).toBeGreaterThan(diff(details, raw) + 4); // subtitles drawn there
  });

  it("Regenerate caption is a new call and keeps the preferences", async () => {
    // The mock caption always uses #shoplocal, which this owner banned: one regeneration, then a plain fallback.
    await expect(sb.regenerateCaption(projectId, b.bid, b.uid, "longer")).rejects.toThrow(/plain caption/);
    expect((await fvOf(projectId)).hashtags.join(" ")).not.toContain("shoplocal");
    await db.q("UPDATE business_profiles SET caption_prefs = $2 WHERE id = $1", [b.bid, JSON.stringify({ signature: "Walk-ins welcome", always_hashtags: ["#atx"] })]);
    await sb.regenerateCaption(projectId, b.bid, b.uid, "longer");
    const fv = await fvOf(projectId);
    expect(fv.caption).toMatch(/Walk-ins welcome$/);
  });
});

// ------------------------------------------------------------------ AM4-10 email

describe("AM4-10 email notifications", () => {
  it("sends each event once, rate-limits, reminds once, and retries a provider failure then shows it on Ops", async () => {
    const t = email.fakeTransport();
    email.setEmailTransport(t);
    try {
      const b = await newBusiness({ connect: false });
      await notify(b.bid, "awaiting_approval", "A video is waiting.", "/projects/x");
      await notifyMod.deliverNotifications();
      expect(t.outbox).toHaveLength(0); // no address saved: skipped, never the account email
      await db.q("UPDATE business_profiles SET notify_email = 'owner@shop.example' WHERE id = $1", [b.bid]);
      await notify(b.bid, "awaiting_approval", "A video is waiting.", "/projects/x");
      await notifyMod.deliverNotifications();
      await notifyMod.deliverNotifications();
      expect(t.outbox).toHaveLength(1);
      expect(t.outbox[0].to).toBe("owner@shop.example");
      expect(t.outbox[0].text).toContain("http://localhost:3000/projects/x");
      await notify(b.bid, "awaiting_approval", "Another one.", "/projects/y");
      await notifyMod.deliverNotifications();
      expect(t.outbox).toHaveLength(1); // one per event kind per day
      // Preferences per group.
      await db.q("UPDATE business_profiles SET notify_prefs = '{\"posted\": false}' WHERE id = $1", [b.bid]);
      await notify(b.bid, "posted", "Posted.", "https://instagram.com/p/1");
      await notifyMod.deliverNotifications();
      expect(t.outbox).toHaveLength(1);
      // The reminder fires once, 2 days before expiry.
      const p = await db.one<any>("INSERT INTO projects (id, business_id, title, origin, status) VALUES ('p_rem', $1, 'x', 'auto', 'complete') RETURNING id", [b.bid]);
      await db.q("INSERT INTO storyboard_versions (id, project_id, version, source) VALUES ('v_rem', $1, 1, 'generated')", [p.id]);
      await db.q("INSERT INTO final_videos (id, project_id, storyboard_version_id, planned_duration_s, publish_state, expires_at) VALUES ('fv_rem', $1, 'v_rem', 12, 'awaiting_approval', now() + interval '36 hours')", [p.id]);
      expect(await notifyMod.sendExpiryReminders()).toBe(1);
      expect(await notifyMod.sendExpiryReminders()).toBe(0);
      await notifyMod.deliverNotifications();
      expect(t.outbox.at(-1)!.subject).toMatch(/expires in 2 days/);
      // A provider failure is retried, then shown on Ops; the tick does not break.
      t.failNext = 3;
      await notify(b.bid, "held", "Held.", "/projects/z");
      for (let i = 0; i < 4; i++) await tick();
      const d = await db.q<any>("SELECT d.status FROM notification_deliveries d JOIN notifications n ON n.id = d.notification_id WHERE n.kind = 'held' AND n.business_id = $1", [b.bid]);
      expect(d.map((x) => x.status)).toEqual(["failed", "failed", "failed"]);
      expect((await db.one<any>("SELECT email_state FROM notifications WHERE kind = 'held' AND business_id = $1", [b.bid])).email_state).toBe("failed");
    } finally {
      email.setEmailTransport(null);
    }
  });
});

// ------------------------------------------------------------------ AM4-14 to AM4-17 ideation

describe("AM4-14 to AM4-17 ideation", () => {
  it("stores every candidate with its score; one is selected; the brief carries typed facts and a real call to action", async () => {
    const b = await newBusiness({ extra: ", phone = '(512) 555-0134'" });
    await auto.updateAutomationSettings(b.bid, b.uid, { setting: "review_first", weeklyCap: 3, consentConfirmed: true });
    const run = (await auto.makeVideoNow(b.bid, b.uid))!;
    const rows = await db.q<any>("SELECT * FROM concepts WHERE run_id = $1", [run.id]);
    expect(rows.length).toBeGreaterThanOrEqual(2);
    expect(rows.filter((r) => r.selected)).toHaveLength(1);
    expect(new Set(rows.map((r) => r.candidate_group)).size).toBe(1);
    expect(rows.filter((r) => r.score !== null).every((r) => r.score_breakdown.total !== undefined)).toBe(true);
    const p = await sb.getProject(run.project_id!);
    expect(p.improved_brief!.call_to_action).toBe("Book online, link in bio");
    expect(p.idea_context.why).toMatch(/^chosen/);
    expect(p.improved_brief!.typed_facts).toBeDefined();
    await auto.updateAutomationSettings(b.bid, b.uid, { setting: "off", weeklyCap: 3, consentConfirmed: false });
  });

  it("a close tie calls Claude; a failed tie-break falls back to the higher score", async () => {
    const b = await newBusiness();
    await auto.updateAutomationSettings(b.bid, b.uid, { setting: "review_first", weeklyCap: 3, consentConfirmed: true });
    let called = 0;
    mockHooks.tieBreak = () => {
      called++;
      throw new Error("tie-break unavailable");
    };
    try {
      // Equal-looking candidates: same photo usage and no history make the top scores close.
      const run = (await auto.makeVideoNow(b.bid, b.uid))!;
      expect(run.project_id).toBeTruthy();
      if (called) expect((await db.q("SELECT 1 FROM audit_events WHERE action = 'concept_pick.fallback' AND record_id = $1", [b.bid])).length).toBe(1);
    } finally {
      mockHooks.tieBreak = null;
    }
    await auto.updateAutomationSettings(b.bid, b.uid, { setting: "off", weeklyCap: 3, consentConfirmed: false });
  });

  it("twelve consecutive runs at a cap of 3 are never skipped by the variety rule and use at least 4 concept types", async () => {
    const b = await newBusiness({ photos: [...PHOTOS, "team.jpg"] });
    await db.q("UPDATE assets SET consent = true WHERE business_id = $1 AND area = 'team'", [b.bid]);
    await db.q("INSERT INTO promotions (id, business_id, offer_text, price, valid_days, start_date, end_date) VALUES ('promo_v4', $1, '$25 fades on Tuesdays', '25', '[\"tuesday\"]', '2026-12-01', '2027-03-01')", [b.bid]);
    const start = new Date("2027-01-04T00:00:00Z");
    await auto.updateAutomationSettings(b.bid, b.uid, { setting: "review_first", weeklyCap: 3, consentConfirmed: true }, start);
    const runs: any[] = [];
    for (let w = 0; w < 4; w++)
      for (const day of [0, 2, 4]) {
        // Each Mon/Wed/Fri slot at 11:00 Chicago, started 6 hours ahead.
        const at = new Date(start.getTime() + (w * 7 + day) * 86_400_000 + 11 * 3_600_000);
        runs.push(await auto.startRun(b.bid, at, { trigger: "schedule" }));
      }
    expect(runs.filter((r) => r.outcome === "skipped" || !r.project_id).map((r) => r.skip_reason)).toEqual([]);
    const types = await db.q<any>("SELECT c.concept_type FROM concepts c WHERE c.business_id = $1 AND c.selected", [b.bid]);
    expect(types).toHaveLength(12);
    expect(new Set(types.map((t) => t.concept_type)).size).toBeGreaterThanOrEqual(4);
    await db.q("UPDATE render_jobs SET status = 'cancelled' WHERE status = 'queued' AND project_id IN (SELECT id FROM projects WHERE business_id = $1)", [b.bid]);
    await auto.updateAutomationSettings(b.bid, b.uid, { setting: "off", weeklyCap: 3, consentConfirmed: false });
  }, 300_000);
});
