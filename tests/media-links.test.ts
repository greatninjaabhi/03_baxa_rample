// Media links stay the same between page refreshes (so browsers reuse cached files),
// and photos can be served as small previews.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rample-media-"));
Object.assign(process.env, { PGLITE_DIR: "memory://", STORAGE_DIR: path.join(tmp, "storage"), AI_MODE: "mock", APP_SECRET: "test-secret-0123456789" });
delete process.env.SUPABASE_URL;
delete process.env.SUPABASE_SERVICE_ROLE_KEY;

const storage = await import("@/lib/server/storage");
const { GET } = await import("@/app/api/media/[...path]/route");

async function fetchMedia(link: string) {
  const u = new URL(link, "http://localhost");
  const parts = u.pathname.replace(/^\/api\/media\//, "").split("/");
  return GET(new Request(u), { params: Promise.resolve({ path: parts }) });
}

describe("media links", () => {
  it("stay identical within a window and always leave at least the asked time", () => {
    const t = 1_800_000_000_000;
    expect(storage.stableExpiry(3600, t)).toBe(storage.stableExpiry(3600, t + 4000));
    for (const off of [0, 1000, 1_799_000, 3_599_000]) {
      const exp = storage.stableExpiry(3600, t + off);
      const left = exp - Math.floor((t + off) / 1000);
      expect(left).toBeGreaterThanOrEqual(3600);
      expect(left).toBeLessThanOrEqual(7200);
    }
    expect(storage.signedUrl("a/b.jpg")).toBe(storage.signedUrl("a/b.jpg"));
  });

  it("serves a small preview of a photo and the full file otherwise", async () => {
    const src = path.join(tmp, "big.jpg");
    execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=1080x1920:rate=1", "-frames:v", "1", src]);
    await storage.putLocalFile("biz/photo.jpg", src);

    const full = await fetchMedia(storage.signedUrl("biz/photo.jpg")!);
    expect(full.status).toBe(200);
    const fullBytes = (await full.arrayBuffer()).byteLength;

    const small = await fetchMedia(storage.signedUrl("biz/photo.jpg", 3600, "small")!);
    expect(small.status).toBe(200);
    expect(small.headers.get("content-type")).toBe("image/jpeg");
    expect((await small.arrayBuffer()).byteLength).toBeLessThan(fullBytes);
    expect(await storage.fileExists("thumbs/540/biz/photo.jpg")).toBe(true);

    const bad = await fetchMedia(storage.signedUrl("biz/photo.jpg")!.replace(/sig=[^&]+/, "sig=nope"));
    expect(bad.status).toBe(403);
  });
});
