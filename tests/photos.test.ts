// Photo library mass select: disable, re-enable and delete many photos at once.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rample-photos-"));
Object.assign(process.env, { PGLITE_DIR: "memory://", STORAGE_DIR: path.join(tmp, "storage"), AI_MODE: "mock", SOCIAL_MODE: "mock", APP_SECRET: "test-secret-0123456789", PRE_PRODUCTION: "false" });

const db = await import("@/lib/server/db");
const { createUser } = await import("@/lib/server/accounts");
const assets = await import("@/lib/server/pipeline/assets");
const { getLibraryStatus, getAssets } = await import("@/lib/server/repo");
const { eligibleAssetSummaries } = await import("@/lib/server/pipeline/context");
const { photoEligibility } = await import("@/lib/core/automation-rules");
const drive = await import("@/lib/server/drive");

const NAMES = ["storefront.jpg", "sign.jpg", "interior.jpg", "chair.jpg", "products.jpg", "finished.jpg", "waiting.jpg"];
let owner: { id: string };
let businessId: string;
let ids: string[] = [];

function photo(name: string): Buffer {
  const f = path.join(tmp, name);
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=1600x1200:rate=1", "-frames:v", "1", f]);
  return fs.readFileSync(f);
}

beforeAll(async () => {
  owner = await createUser("owner@example.com", "correct horse battery");
  businessId = (await db.one<{ id: string }>("SELECT id FROM business_profiles WHERE owner_user_id = $1", [owner.id])).id;
  for (const n of NAMES) ids.push((await assets.uploadPhoto({ businessId, actor: owner.id, filename: n, data: photo(n), rightsConfirmed: true, customerFace: false, consent: false })).id);
});

afterAll(async () => {
  await db.resetDbForTests();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("photo library mass select", () => {
  it("a disabled photo is not usable", () => {
    const base = { id: "a", area: "sign", tag_status: "tagged", low_res: false, bad_orientation: false, customer_face: false, consent: false, animation_suitability: "high" };
    expect(photoEligibility(base).eligible).toBe(true);
    expect(photoEligibility({ ...base, disabled: true })).toEqual({ eligible: false, reason: "disabled" });
  });

  it("disables and re-enables many photos, and disabled photos leave videos and the library count", async () => {
    expect((await getLibraryStatus(businessId)).eligibleCount).toBe(7);
    const r = await assets.setAssetsDisabled(businessId, ids.slice(0, 3), owner.id, true);
    expect(r.done).toBe(3);
    expect((await getLibraryStatus(businessId)).eligibleCount).toBe(4);
    const offered = (await eligibleAssetSummaries(businessId)).map((a) => a.id);
    for (const id of ids.slice(0, 3)) expect(offered).not.toContain(id);
    await assets.setAssetsDisabled(businessId, [ids[0]], owner.id, false);
    const rows = await getAssets(businessId);
    expect(rows.filter((a) => a.disabled).map((a) => a.id).sort()).toEqual(ids.slice(1, 3).sort());
    expect((await db.q("SELECT 1 FROM audit_events WHERE action IN ('assets.disabled','assets.enabled')")).length).toBe(2);
  });

  it("deletes many photos, skips one in a rendering video, and ignores another business's photo", async () => {
    // Put ids[3] in a version that is rendering: it must be kept.
    await db.q("INSERT INTO projects (id, business_id, title, origin, status) VALUES ('p1', $1, 't', 'manual', 'rendering')", [businessId]);
    await db.q("INSERT INTO storyboard_versions (id, project_id, version, source, state) VALUES ('v1', 'p1', 1, 'generated', 'rendering')");
    await db.q("INSERT INTO scenes (id, storyboard_version_id, scene_order, role, duration_s, background_asset_id, treatment, shot_type) VALUES ('s1','v1',1,'hook',3,$1,'animate','wide')", [ids[3]]);
    const other = await createUser("other@example.com", "correct horse battery");
    const otherBiz = (await db.one<{ id: string }>("SELECT id FROM business_profiles WHERE owner_user_id = $1", [other.id])).id;
    const theirs = (await assets.uploadPhoto({ businessId: otherBiz, actor: other.id, filename: "x.jpg", data: photo("x.jpg"), rightsConfirmed: true, customerFace: false, consent: false })).id;

    const r = await assets.deleteAssets(businessId, [ids[1], ids[2], ids[3], theirs], owner.id);
    expect(r.done).toBe(2);
    expect(r.skipped.map((x) => x.id)).toEqual([ids[3]]);
    expect(r.skipped[0].reason).toMatch(/rendering or in review/);
    const left = (await getAssets(businessId)).map((a) => a.id);
    expect(left).toContain(ids[3]);
    expect(left).not.toContain(ids[1]);
    expect((await getAssets(otherBiz)).map((a) => a.id)).toContain(theirs);
    await expect(assets.deleteAssets(businessId, [], owner.id)).rejects.toThrow(/Select at least one/);
  });

  it("the database scheduler token authorizes a kick, and a kick ticks while work is in flight", async () => {
    const { token } = await db.one<{ token: string }>("SELECT token FROM scheduler_token WHERE id = 1");
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(await drive.kickAuthorized(`Bearer ${token}`)).toBe(true);
    expect(await drive.kickAuthorized("Bearer wrong")).toBe(false);
    expect(await drive.kickAuthorized("")).toBe(false);
    process.env.CRON_SECRET = "cron-secret-for-test";
    expect(await drive.kickAuthorized("Bearer cron-secret-for-test")).toBe(true);
    delete process.env.CRON_SECRET;
    // The rendering version from the previous test is in-flight work.
    expect(await drive.workBusy()).toBe(true);
    expect(await drive.kick(Date.now())).toBe(1); // past its window: one tick, then stop
    await db.q("UPDATE storyboard_versions SET state = 'failed' WHERE id = 'v1'");
    expect(await drive.workBusy()).toBe(false);
    expect(await drive.kick(Date.now() + 60_000)).toBe(1); // nothing in flight: one tick, then stop
  });
});
