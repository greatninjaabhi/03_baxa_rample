// End-to-end pipeline test in mock mode: embedded Postgres, mock Claude, mock
// providers, mock Instagram, and the real FFmpeg assembler.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rample-test-"));
Object.assign(process.env, {
  PGLITE_DIR: "memory://",
  STORAGE_DIR: path.join(tmp, "storage"),
  AI_MODE: "mock",
  SOCIAL_MODE: "mock",
  PUBLISH_POLL_SECONDS: "0",
  VOICE_BUILTIN: "on",
  APP_SECRET: "test-secret-0123456789",
  // The production gates are tested by default; the pre-production test mode has its own tests below.
  PRE_PRODUCTION: "false",
});

const db = await import("@/lib/server/db");
const { setAdapter } = await import("@/lib/server/providers");
const { fakeProvider, failingModels, backupModels, brokeModels } = await import("./support/fake-provider");
const usage = await import("@/lib/server/usage");
setAdapter(fakeProvider);
const { createUser, login, userForSession } = await import("@/lib/server/accounts");
const { uploadPhoto, updateAssetTags } = await import("@/lib/server/pipeline/assets");
const sb = await import("@/lib/server/pipeline/storyboard");
const { tick } = await import("@/lib/server/jobs");
const drive = await import("@/lib/server/drive");
const { latestFinalVideo } = await import("@/lib/server/pipeline/assemble");
const fb = await import("@/lib/server/pipeline/feedback");
const auto = await import("@/lib/server/pipeline/automation");
const social = await import("@/lib/server/pipeline/social");
const review = await import("@/lib/server/pipeline/review");
const concepts = await import("@/lib/server/pipeline/concepts");
const { deleteProject } = await import("@/lib/server/pipeline/projects");
const { mockIgState } = await import("@/lib/server/social/instagram");
const { probe } = await import("@/lib/server/media/ffmpeg");
const { localPath } = await import("@/lib/server/storage");

let owner: { id: string };
let staff: { id: string };
let businessId: string;
let promoId: string;

async function tickUntil(cond: () => Promise<boolean>, max = 40) {
  for (let i = 0; i < max; i++) {
    await tick();
    if (await cond()) return;
  }
  const dump = {
    projects: await db.q("SELECT id, origin, status, failure_reason FROM projects ORDER BY created_at DESC LIMIT 3"),
    versions: await db.q("SELECT project_id, version, state, approval_type FROM storyboard_versions ORDER BY created_at DESC LIMIT 3"),
    jobs: await db.q("SELECT model_id, status, failure_kind, error, attempt_number FROM render_jobs ORDER BY created_at DESC LIMIT 6"),
    finals: await db.q("SELECT assembly_status, technical_check_status, technical_check_detail, publish_state, review_status FROM final_videos ORDER BY created_at DESC LIMIT 3"),
    errors: await db.q("SELECT action, record_id, detail FROM audit_events WHERE action LIKE '%error%' OR action LIKE '%fail%' ORDER BY created_at DESC LIMIT 5"),
  };
  throw new Error("condition not reached: " + JSON.stringify(dump, null, 1));
}

function photo(name: string, w = 1600, h = 1200): Buffer {
  const f = path.join(tmp, name);
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", `testsrc2=size=${w}x${h}:rate=1`, "-frames:v", "1", f]);
  return fs.readFileSync(f);
}

beforeAll(async () => {
  await db.getDb();
  owner = await createUser("owner@example.com", "correct horse battery");
  staff = await createUser("staff@example.com", "correct horse battery");
  businessId = (await db.one<{ id: string }>("SELECT id FROM business_profiles WHERE owner_user_id = $1", [owner.id])).id;
  await db.q(
    "UPDATE business_profiles SET name='Fresh Fades', business_type='barbershop', audience='local men', services=$2, tone='confident', booking_link='https://book.example/fresh', extra_facts='Open until 7pm on weekdays.' WHERE id=$1",
    [businessId, JSON.stringify([{ name: "Fade", price: "30" }])],
  );
  for (const n of ["storefront.jpg", "sign.jpg", "interior.jpg", "chair.jpg", "products.jpg", "finished.jpg", "waiting.jpg"]) {
    await uploadPhoto({ businessId, actor: owner.id, filename: n, data: photo(n), rightsConfirmed: true, customerFace: false, consent: false });
  }
});

afterAll(async () => {
  await db.resetDbForTests();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("single account", () => {
  it("only accepts the fixed login and creates the account with a business on first use", async () => {
    await expect(login("test@rample.ai", "wrong-password")).rejects.toThrow("incorrect");
    await expect(login("owner@example.com", "correct horse battery")).rejects.toThrow("incorrect");
    const first = await userForSession(await login(" Test@Rample.ai ", "baxatest"));
    const second = await userForSession(await login("test@rample.ai", "baxatest"));
    expect(first?.email).toBe("test@rample.ai");
    expect(second?.id).toBe(first?.id);
    const profiles = await db.q("SELECT id FROM business_profiles WHERE owner_user_id = $1", [first!.id]);
    expect(profiles).toHaveLength(1);
  });
});

describe("onboarding", () => {
  it("rejects photos without rights and flags low resolution", async () => {
    await expect(uploadPhoto({ businessId, actor: owner.id, filename: "x.jpg", data: photo("x.jpg"), rightsConfirmed: false, customerFace: false, consent: false })).rejects.toThrow(/right to use/);
    const small = await uploadPhoto({ businessId, actor: owner.id, filename: "detail-small.jpg", data: photo("small.jpg", 640, 480), rightsConfirmed: true, customerFace: false, consent: false });
    expect(small.low_res).toBe(true);
    expect(small.tag_status).toBe("tagged");
  });
  it("blocks a customer-face photo without consent at the database", async () => {
    const face = await uploadPhoto({ businessId, actor: owner.id, filename: "team.jpg", data: photo("team.jpg"), rightsConfirmed: true, customerFace: true, consent: false });
    const v = await db.one<{ id: string }>("SELECT id FROM storyboard_versions LIMIT 1").catch(() => null);
    expect(v).toBeNull();
    // Direct insert attempt is refused by the trigger.
    await db.q("INSERT INTO projects (id, business_id, title, origin) VALUES ('p_c', $1, 't', 'manual')", [businessId]);
    await db.q("INSERT INTO storyboard_versions (id, project_id, version, source) VALUES ('v_c', 'p_c', 1, 'generated')");
    await expect(
      db.q("INSERT INTO scenes (id, storyboard_version_id, scene_order, role, duration_s, background_asset_id, treatment, shot_type) VALUES ('s_c','v_c',1,'hook',3,$1,'animate','wide')", [face.id]),
    ).rejects.toThrow(/consent_required/);
    await updateAssetTags(businessId, face.id, owner.id, { consent: true });
    await db.q("INSERT INTO scenes (id, storyboard_version_id, scene_order, role, duration_s, background_asset_id, treatment, shot_type) VALUES ('s_c','v_c',1,'hook',3,$1,'animate','wide')", [face.id]);
    // There is no render gate: a job can be queued for an unapproved version.
    await db.q("INSERT INTO render_jobs (id, scene_id, project_id, storyboard_version_id, initiated_by, provider, model_id, idempotency_key, attempt_number) VALUES ('j','s_c','p_c','v_c','x','higgsfield','kling-4-0','k',1)");
    await db.q("DELETE FROM projects WHERE id = 'p_c'");
  });
});

describe("Manual Mode", () => {
  let projectId: string;
  it("improves the prompt, asks one clarifying question, and drafts a valid storyboard", async () => {
    const p = await sb.createManualProject({ businessId, actor: owner.id, prompt: "$25 Tuesday Fade special" });
    projectId = p.id;
    expect(p.improved_brief?.offer).toContain("$25");
    expect(p.clarifying_question).toBeTruthy();
    await sb.answerClarifying(p.id, businessId, owner.id, "It ends Nov 30");
    const after = await sb.getProject(p.id);
    expect(after.clarifying_question).toBeNull();
    const v1 = await sb.generateStoryboard(p.id, owner.id);
    expect(v1.version).toBe(1);
    expect(v1.state).toBe("draft");
    const scenes = await sb.getScenes(v1.id);
    expect(scenes[0].role).toBe("hook");
    expect(scenes[0].on_screen_text).toContain("$25");
    expect(Number(v1.runtime_s)).toBeGreaterThanOrEqual(10);
    // Every scene, the end card included, is an AI-animated clip routed to one of the top models.
    expect(scenes.every((s) => s.treatment === "animate" || s.treatment === "end_card")).toBe(true);
    const animated = scenes;
    for (const s of animated) {
      expect(["kling-4-0", "seedance-2-5", "wan-3-0-prime", "gemini-omni-1-2-flash"]).toContain(s.model_id);
      expect(s.model_id).toBeTruthy();
      expect(s.fallback_model_ids.length).toBeGreaterThan(0);
      expect(s.motion_prompt).toMatch(/background/i);
    }
    const decisions = await db.q("SELECT * FROM router_decisions WHERE storyboard_version_id = $1", [v1.id]);
    expect(decisions.length).toBe(animated.length);
  });
  it("revises into a new version, re-routing only changed scenes, and approves only the latest", async () => {
    const v2 = await sb.reviseByChat(projectId, businessId, owner.id, "make it shorter");
    expect(v2.version).toBe(2);
    expect(v2.parent_version).toBe(1);
    const reused = await db.q("SELECT source FROM router_decisions WHERE storyboard_version_id = $1", [v2.id]);
    expect(reused.some((d: any) => d.source === "reused")).toBe(true);
    await expect(sb.approveVersion(projectId, businessId, 1, owner.id)).rejects.toThrow(/latest/);
    const v3 = await sb.reviseInline(projectId, businessId, owner.id, [{ scene_order: 2, on_screen_text: "Sharp fades" }]);
    expect(v3.version).toBe(3);
    await expect(sb.reviseInline(projectId, businessId, owner.id, [{ scene_order: 2, on_screen_text: "Now 40% off" }])).rejects.toThrow(/Fact check/);
  });
  it("renders after approval, falls back on provider failure, assembles, and passes the technical check", async () => {
    const latest = (await sb.latestVersion(projectId))!;
    const scenes = await sb.getScenes(latest.id);
    const firstAnimated = scenes.find((s) => s.treatment === "animate")!;
    failingModels.add(firstAnimated.model_id!);
    // The fallback model's provider is "out of credits", so it runs on the Pika backup.
    // Make the fallback a Higgsfield model so the switch to its Pika backup is exercised.
    const hfFallback = ["kling-4-0", "seedance-2-5", "wan-3-0-prime"].find((m) => m !== firstAnimated.model_id)!;
    firstAnimated.fallback_model_ids = [hfFallback];
    await db.q("UPDATE scenes SET fallback_model_ids = $2 WHERE id = $1", [firstAnimated.id, JSON.stringify([hfFallback])]);
    backupModels.add(hfFallback);
    // Another scene's Higgsfield model accepts the job and then fails for lack of credits:
    // the same job is retried on the Pika backup, without using up a fallback attempt.
    const brokeScene = scenes.find((s) => s.treatment === "animate" && s.id !== firstAnimated.id);
    const brokeModel = ["kling-4-0", "seedance-2-5", "wan-3-0-prime"].find((m) => m !== firstAnimated.model_id && m !== hfFallback)!;
    if (brokeScene) {
      brokeScene.model_id = brokeModel;
      await db.q("UPDATE scenes SET model_id = $2, fallback_model_ids = '[]' WHERE id = $1", [brokeScene.id, brokeModel]);
      brokeModels.add(brokeModel);
    }
    expect(brokeScene).toBeTruthy();
    // No credits before approval.
    expect((await db.q("SELECT * FROM render_jobs WHERE project_id = $1", [projectId])).length).toBe(0);
    await sb.approveVersion(projectId, businessId, latest.version, owner.id);
    await expect(sb.reviseByChat(projectId, businessId, owner.id, "longer")).rejects.toThrow(/locked/);
    // The post-approval driver alone takes the video from approval to assembled, with no tick from anyone else.
    expect(await drive.projectBusy(projectId)).toBe(true);
    process.env.DRIVE_TICK_MS = "0";
    expect(await drive.driveProject(projectId, Date.now() + 10 * 60_000)).toBe(false);
    expect((await sb.getProject(projectId)).status).toBe("complete");
    failingModels.clear();
    const jobs = await db.q<any>("SELECT * FROM render_jobs WHERE scene_id = $1 ORDER BY attempt_number", [firstAnimated.id]);
    expect(jobs[0].status).toBe("failed");
    expect(jobs[0].failure_kind).toBe("provider");
    expect(jobs[1].model_id).toBe(firstAnimated.fallback_model_ids[0]);
    expect(jobs[1].status).toBe("succeeded");
    expect(jobs[1].provider).toBe("pika");
    const fbModel = (await (await import("@/lib/server/repo")).getRegistry()).find((m) => m.model_id === jobs[1].model_id)!;
    expect(Number(jobs[1].credits_used)).toBeCloseTo(fakeProvider.cost(fbModel, Number(firstAnimated.duration_s), "pika"), 3);
    expect((await db.q("SELECT 1 FROM audit_events WHERE action = 'render.provider_switched' AND record_id = $1", [jobs[1].id])).length).toBe(1);
    backupModels.clear();
    if (brokeScene) {
      brokeModels.clear();
      const bj = await db.q<any>("SELECT * FROM render_jobs WHERE scene_id = $1", [brokeScene.id]);
      expect(bj).toHaveLength(1);
      expect(bj[0]).toMatchObject({ status: "succeeded", provider: "pika", attempt_number: 1 });
      expect((await db.q("SELECT 1 FROM audit_events WHERE action = 'render.out_of_credits_retry' AND record_id = $1", [bj[0].id])).length).toBe(1);
    }
    const fv = (await latestFinalVideo(projectId))!;
    expect(fv.technical_check_status).toBe("passed");
    const pr = await probe(await localPath(fv.file_path!));
    expect(pr.width).toBe(1080);
    expect(pr.height).toBe(1920);
    expect(pr.hasAudio).toBe(true);
    expect(Math.abs(pr.durationS! - Number(latest.runtime_s))).toBeLessThanOrEqual(0.5);
    expect(fv.publish_state).toBe("not_posted");
    // Render cost in dollars: billed seconds times the model's per-second price, for successful jobs only.
    const ok = await db.q<any>(
      "SELECT r.credits_used, r.model_id, s.duration_s, m.cost_per_second, m.min_duration FROM render_jobs r JOIN scenes s ON s.id = r.scene_id JOIN model_registry m ON m.model_id = r.model_id WHERE r.project_id = $1 AND r.status = 'succeeded' AND r.provider = m.provider",
      [projectId],
    );
    expect(ok.length).toBeGreaterThan(0);
    for (const j of ok) expect(Number(j.credits_used)).toBeCloseTo(Math.max(Math.ceil(Number(j.duration_s)), Number(j.min_duration)) * Number(j.cost_per_second), 3);
    const costs = (await usage.projectCosts([projectId])).get(projectId)!;
    const all = await db.q<any>("SELECT credits_used FROM render_jobs WHERE project_id = $1 AND status = 'succeeded'", [projectId]);
    expect(costs.video).toBeCloseTo(all.reduce((t: number, j: any) => t + Number(j.credits_used), 0), 4);
    expect(costs.video).toBeGreaterThan(0);
    // Claude calls made inside a project's scope are charged to that project.
    await usage.withUsageScope({ businessId, projectId }, () =>
      usage.recordClaudeUsage({ model: "claude-opus-5-5", usage: { input_tokens: 10_000, output_tokens: 2_000, iterations: null } }, "storyboard"),
    );
    const after = (await usage.projectCosts([projectId])).get(projectId)!;
    expect(after.claude - costs.claude).toBeCloseTo(0.08, 6); // 10k in at $4/M + 2k out at $20/M
    expect(after.total).toBeCloseTo(after.video + after.claude, 6);
  });
  it("requires a reason on thumbs down and records stars", async () => {
    const fv = (await latestFinalVideo(projectId))!;
    await expect(fb.submitFeedback({ fvId: fv.id, businessId, userId: owner.id, thumb: "down", reason: " ", stars: 2 })).rejects.toThrow(/why/);
    await fb.submitFeedback({ fvId: fv.id, businessId, userId: owner.id, thumb: "down", reason: "Hands looked odd", stars: 2 });
    const rows = await db.q<any>("SELECT * FROM video_feedback WHERE final_video_id = $1", [fv.id]);
    expect(rows[0].stars).toBe(2);
  });
});

describe("Suggest ideas and steer", () => {
  it("returns three concepts of different types and prefills a brief", async () => {
    await db.q("INSERT INTO promotions (id, business_id, offer_text, price, valid_days, start_date, end_date) VALUES ('promo1', $1, '$25 fades on Tuesdays', '25', '[\"tuesday\"]', CURRENT_DATE - 1, CURRENT_DATE + 30)", [businessId]);
    promoId = "promo1";
    const ideas = await concepts.suggestIdeas(businessId, owner.id);
    expect(ideas).toHaveLength(3);
    expect(new Set(ideas.map((i) => i.concept_type)).size).toBe(3);
    expect(ideas.find((i) => i.concept_type === "offer")?.facts_used).toContain(`promotion:${promoId}`);
    const p = await concepts.pickConcept(ideas[0].id, businessId, owner.id);
    expect(p.origin).toBe("suggested");
    expect(p.improved_brief).toBeTruthy();
    expect((await db.q("SELECT * FROM render_jobs WHERE project_id = $1", [p.id])).length).toBe(0);
  });
  it("warns when a steer states numbers, and allows one active steer", async () => {
    const today = new Date().toISOString().slice(0, 10);
    const r = await concepts.setSteer(businessId, owner.id, "Back-to-school sale, 20% off", today, today);
    expect(r.warning).toMatch(/promotion/);
    await expect(concepts.setSteer(businessId, owner.id, "Something else", today, today)).rejects.toThrow(/One steer/);
    await concepts.endSteer(businessId, owner.id);
  });
});

describe("Automatic Mode", () => {
  it("skips the run when it is not eligible", async () => {
    await expect(auto.updateAutomationSettings(businessId, owner.id, { setting: "review_first", weeklyCap: 3, consentConfirmed: true })).rejects.toThrow(/Connect Instagram/);
    await social.completeConnection(businessId, owner.id, "fresh_fades");
    // Auto-post is available straight away; there is no earning period.
    await auto.updateAutomationSettings(businessId, owner.id, { setting: "auto_post", weeklyCap: 3, consentConfirmed: true });
    expect((await db.one<{ automatic_mode_setting: string }>("SELECT automatic_mode_setting FROM business_profiles WHERE id = $1", [businessId])).automatic_mode_setting).toBe("auto_post");
    await auto.updateAutomationSettings(businessId, owner.id, { setting: "review_first", weeklyCap: 3, consentConfirmed: true });
    await db.q("UPDATE business_profiles SET next_run_at = now() + interval '30 days' WHERE id = $1", [businessId]);
    await auto.setPaused(businessId, owner.id, true);
    const run = await auto.startRun(businessId);
    expect(run?.outcome).toBe("skipped");
    expect(run?.skip_reason).toMatch(/paused/i);
    await auto.setPaused(businessId, owner.id, false);
  });
  it("Review first: scheduler run lands as Awaiting approval, a thumbs up posts with the AI flag", async () => {
    await db.q("UPDATE business_profiles SET next_run_at = now() - interval '1 minute' WHERE id = $1", [businessId]);
    await tick();
    const run = await db.one<any>("SELECT * FROM automation_runs WHERE business_id = $1 ORDER BY created_at DESC LIMIT 1", [businessId]);
    expect(run.project_id).toBeTruthy();
    const v = (await sb.latestVersion(run.project_id))!;
    expect(v.approval_type).toBe("policy");
    await tickUntil(async () => (await latestFinalVideo(run.project_id))?.publish_state === "awaiting_approval");
    const fv = (await latestFinalVideo(run.project_id))!;
    expect(fv.caption).toBeTruthy();
    const res = await fb.submitFeedback({ fvId: fv.id, businessId, userId: owner.id, thumb: "up", stars: 5 });
    expect(res.posted).toBe(true);
    await tickUntil(async () => (await latestFinalVideo(run.project_id))?.publish_state === "posted");
    const post = mockIgState().posts.at(-1)!;
    expect(post.isAiGenerated).toBe(true);
    const job = await db.one<any>("SELECT * FROM publish_jobs WHERE final_video_id = $1", [fv.id]);
    expect(job.status).toBe("published");
    expect(job.permalink).toMatch(/instagram\.com/);
    // The public link was revoked after publishing.
    expect((await db.one<any>("SELECT revoked_at FROM public_links WHERE token = $1", [post.videoUrl.split("/").pop()])).revoked_at).toBeTruthy();
    const notes = await db.q<any>("SELECT * FROM notifications WHERE business_id = $1 AND kind = 'posted'", [businessId]);
    expect(notes[0].message).toMatch(/API cost: \$\d+\.\d{2}/);
    expect((await db.one<any>("SELECT outcome FROM automation_runs WHERE id = $1", [run.id])).outcome).toBe("posted");
  });
  it("deletes a manual project", async () => {
    const p = await sb.createManualProject({ businessId, actor: owner.id, prompt: "Show off the shop" });
    await sb.generateStoryboard(p.id, owner.id);
    await deleteProject(p.id, businessId, owner.id);
    expect((await db.q("SELECT * FROM projects WHERE id = $1 AND deleted_at IS NOT NULL", [p.id])).length).toBe(1);
  });
  it("Auto-post: no reviewer step; the video posts after the final checks, and a pause holds it", async () => {
    // "Post as soon as ready" (no slots): slot timing has its own tests in v4.test.ts.
    await auto.updateAutomationSettings(businessId, owner.id, { setting: "auto_post", weeklyCap: 3, consentConfirmed: true, slots: "asap" });
    await db.q("UPDATE business_profiles SET next_run_at = now() + interval '30 days' WHERE id = $1", [businessId]);
    const tooSoon = await auto.startRun(businessId);
    expect(tooSoon?.skip_reason).toMatch(/24 hours/);
    await db.q("UPDATE publish_jobs SET published_at = now() - interval '2 days'");
    const before = await review.reviewIssueCount();
    const run = (await auto.startRun(businessId))!;
    expect(run.setting).toBe("auto_post");
    // Owner pauses while it renders: the finished video is held instead of posted, and nothing goes to the Review tab.
    await auto.setPaused(businessId, owner.id, true);
    await tickUntil(async () => (await latestFinalVideo(run.project_id!))?.publish_state === "awaiting_approval");
    const fv = (await latestFinalVideo(run.project_id!))!;
    expect(fv.review_status).toBe("none");
    expect(await review.reviewIssueCount()).toBe(before);
    await auto.setPaused(businessId, owner.id, false);
    const r = await fb.submitFeedback({ fvId: fv.id, businessId, userId: owner.id, thumb: "up", stars: 4 });
    expect(r.posted).toBe(true);
    await tickUntil(async () => (await latestFinalVideo(run.project_id!))?.publish_state === "posted");
    // Unpaused, the next video posts on its own with no approval.
    await db.q("UPDATE publish_jobs SET published_at = now() - interval '2 days'");
    await db.q("UPDATE automation_runs SET created_at = now() - interval '8 days'");
    const next = (await auto.startRun(businessId))!;
    expect(next.skip_reason).toBeNull();
    await tickUntil(async () => (await latestFinalVideo(next.project_id!))?.publish_state === "posted");
    expect((await latestFinalVideo(next.project_id!))!.review_status).toBe("none");
  });
  it("only a major problem reaches the Review tab, with a notice that points there", async () => {
    await db.q("UPDATE publish_jobs SET published_at = now() - interval '3 days'");
    await db.q("UPDATE automation_runs SET created_at = now() - interval '8 days'");
    for (const m of await db.q<{ model_id: string }>("SELECT model_id FROM model_registry")) failingModels.add(m.model_id);
    const before = await review.reviewIssueCount();
    const run = (await auto.startRun(businessId))!;
    expect(run.skip_reason).toBeNull();
    await tickUntil(async () => (await sb.getProject(run.project_id!)).status === "needs_review");
    failingModels.clear();
    expect(await review.reviewIssueCount()).toBe(before + 1);
    const note = await db.one<any>("SELECT * FROM notifications WHERE business_id = $1 AND kind = 'needs_review' ORDER BY created_at DESC LIMIT 1", [businessId]);
    expect(note.message).toMatch(/Action needed.*Review tab/);
    expect(note.link).toBe("/staff/review");
    await review.rejectStuckProject(run.project_id!, staff.id, "no model could render it");
    expect(await review.reviewIssueCount()).toBe(before);
    expect((await db.one<any>("SELECT outcome FROM automation_runs WHERE id = $1", [run.id])).outcome).toBe("rejected");
  });
  it("disconnecting pauses Automatic Mode", async () => {
    await social.disconnect(businessId, owner.id);
    const b = await db.one<any>("SELECT paused FROM business_profiles WHERE id = $1", [businessId]);
    expect(b.paused).toBe(true);
  });
});

describe("Supabase URL", () => {
  it("accepts the project URL or a pasted API URL", async () => {
    const { projectUrl } = await import("@/lib/server/storage");
    for (const raw of ["https://abc.supabase.co", "https://abc.supabase.co/", " https://abc.supabase.co/rest/v1/ ", "https://abc.supabase.co/storage/v1"]) {
      expect(projectUrl(raw)).toBe("https://abc.supabase.co");
    }
  });
});

describe("Model registry", () => {
  it("holds the three Higgsfield models, each with a Pika backup, plus Gemini Omni on Pika", async () => {
    const { getRegistry } = await import("@/lib/server/repo");
    const models = await getRegistry();
    expect(models.map((m) => m.model_id).sort()).toEqual(["gemini-omni-1-2-flash", "kling-4-0", "seedance-2-5", "wan-3-0-prime"]);
    for (const m of models.filter((x) => x.provider === "higgsfield")) expect((m.request_config as { backup?: { provider: string } }).backup?.provider, m.model_id).toBe("pika");
    const omni = models.find((m) => m.model_id === "gemini-omni-1-2-flash")!;
    expect(omni).toMatchObject({ provider: "pika", enabled: true, status: "usable", start_image_support: true, aspect_ratios: ["9:16"] });
    expect(Number(omni.max_duration)).toBe(15);
  });
});

describe("Pre-production test mode", () => {
  it("runs Auto-post on demand, repeatedly, with no Instagram linking, consent, caps, gaps, variety rule, or reviewer", async () => {
    process.env.PRE_PRODUCTION = "true";
    try {
      const u = await createUser("preprod@example.com", "correct horse battery");
      const bid = (await db.one<{ id: string }>("SELECT id FROM business_profiles WHERE owner_user_id = $1", [u.id])).id;
      await db.q("UPDATE business_profiles SET name='Test Bakery', business_type='bakery', weekly_video_cap=1 WHERE id=$1", [bid]);
      for (const n of ["storefront.jpg", "sign.jpg", "interior.jpg", "chair.jpg", "products.jpg", "finished.jpg"]) {
        await uploadPhoto({ businessId: bid, actor: u.id, filename: n, data: photo(n), rightsConfirmed: true, customerFace: false, consent: false });
      }
      // No Instagram connection and no consent box: saving Auto-post still works.
      expect(await db.q("SELECT 1 FROM social_connections WHERE business_id = $1", [bid])).toHaveLength(0);
      await auto.updateAutomationSettings(bid, u.id, { setting: "auto_post", weeklyCap: 1, consentConfirmed: false });
      const conn = await db.one<{ username: string; status: string }>("SELECT username, status FROM social_connections WHERE business_id = $1", [bid]);
      expect(conn).toMatchObject({ username: "rample_test", status: "connected" });

      // Two runs back to back: the weekly cap of 1 and the 24-hour gap do not apply, and no reviewer is needed.
      for (let i = 0; i < 2; i++) {
        const run = await auto.runNowForTesting(bid, u.id);
        expect(run.skip_reason ?? "").toBe("");
        expect(run.setting).toBe("auto_post");
        await tickUntil(async () => (await latestFinalVideo(run.project_id!))?.publish_state === "posted");
        const fv = (await latestFinalVideo(run.project_id!))!;
        expect(fv.review_status).toBe("none");
      }
      const posted = await db.q("SELECT 1 FROM publish_jobs pj JOIN final_videos f ON f.id = pj.final_video_id JOIN projects p ON p.id = f.project_id WHERE p.business_id = $1 AND pj.status = 'published'", [bid]);
      // The two run-now runs, plus the first scheduled run that starts when Auto-post is switched on.
      expect(posted.length).toBeGreaterThanOrEqual(2);
    } finally {
      process.env.PRE_PRODUCTION = "false";
    }
  }, 120_000);

  it("refuses run-now outside test mode", async () => {
    await expect(auto.runNowForTesting(businessId, owner.id)).rejects.toThrow(/pre-production/);
  });
  it("charges each video its share of the Claude cost of the idea batch it came from", async () => {
    const p = await db.one<any>("SELECT p.id, c.usage_group FROM projects p JOIN concepts c ON c.id = p.concept_id WHERE c.usage_group IS NOT NULL LIMIT 1");
    // v4 (AM4-17): the batch cost is shared by the selected or shown candidates only.
    const n = (await db.one<any>("SELECT COUNT(*)::int AS n FROM concepts WHERE usage_group = $1 AND (selected OR shown)", [p.usage_group])).n;
    const before = (await usage.projectCosts([p.id])).get(p.id)!.claude;
    await usage.withUsageScope({ businessId, usageGroup: p.usage_group }, () =>
      usage.recordClaudeUsage({ model: "claude-opus-5-5", usage: { input_tokens: 0, output_tokens: 50_000, iterations: null } }, "concepts"),
    );
    const after = (await usage.projectCosts([p.id])).get(p.id)!.claude;
    expect(after - before).toBeCloseTo(1 / n, 6); // $1.00 of output tokens split across the batch
  });
});
