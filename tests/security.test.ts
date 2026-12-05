// Sign-in credentials, rate limits, redirects and uploads.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rample-sec-"));
Object.assign(process.env, { PGLITE_DIR: "memory://", STORAGE_DIR: path.join(tmp, "storage"), AI_MODE: "mock", APP_SECRET: "test-secret-0123456789" });

const { accountCredentials, login, userForSession } = await import("@/lib/server/accounts");
const { hit } = await import("@/lib/server/rate-limit");
const { safeLocalPath } = await import("@/lib/core/safe-path");
const { ffmpeg, SAFE_INPUT } = await import("@/lib/server/media/ffmpeg");

describe("sign-in credentials", () => {
  it("takes the sign-in only from ACCOUNT_EMAIL / ACCOUNT_PASSWORD, with no built-in fallback", async () => {
    expect(accountCredentials({ NODE_ENV: "production" } as NodeJS.ProcessEnv)).toBeNull();
    expect(accountCredentials({ NODE_ENV: "production", ACCOUNT_EMAIL: "owner@shop.com" } as NodeJS.ProcessEnv)).toBeNull();
    expect(accountCredentials({ NODE_ENV: "production", ACCOUNT_EMAIL: "owner@shop.com", ACCOUNT_PASSWORD: "too-short" } as NodeJS.ProcessEnv)).toBeNull();
    const saved = { e: process.env.ACCOUNT_EMAIL, p: process.env.ACCOUNT_PASSWORD };
    delete process.env.ACCOUNT_EMAIL;
    delete process.env.ACCOUNT_PASSWORD;
    await expect(login("anyone@example.com", "any-password-at-all")).rejects.toThrow("not set up");
    if (saved.e !== undefined) process.env.ACCOUNT_EMAIL = saved.e;
    if (saved.p !== undefined) process.env.ACCOUNT_PASSWORD = saved.p;
    expect(accountCredentials({ NODE_ENV: "production", ACCOUNT_EMAIL: "Owner@Shop.com", ACCOUNT_PASSWORD: "a-long-secret-pass" } as NodeJS.ProcessEnv)).toEqual({ email: "owner@shop.com", password: "a-long-secret-pass" });
  });

  it("signs in with the configured password, keeps the same account when the email changes, and ends old sessions on a new password", async () => {
    process.env.ACCOUNT_EMAIL = "owner@shop.com";
    process.env.ACCOUNT_PASSWORD = "first-long-password";
    await expect(login("owner@shop.com", "wrong")).rejects.toThrow("incorrect");
    const t1 = await login("owner@shop.com", "first-long-password");
    const u1 = (await userForSession(t1))!;
    process.env.ACCOUNT_EMAIL = "new@shop.com";
    process.env.ACCOUNT_PASSWORD = "second-long-password";
    await expect(login("new@shop.com", "first-long-password")).rejects.toThrow("incorrect");
    const t2 = await login("new@shop.com", "second-long-password");
    const u2 = (await userForSession(t2))!;
    expect(u2.id).toBe(u1.id);
    expect(u2.email).toBe("new@shop.com");
    expect(await userForSession(t1)).toBeNull();
    delete process.env.ACCOUNT_EMAIL;
    delete process.env.ACCOUNT_PASSWORD;
  });
});

describe("rate limits", () => {
  it("allows the limit within a window, then refuses", async () => {
    const results = [];
    for (let i = 0; i < 4; i++) results.push((await hit("test:key", 3, 60)).ok);
    expect(results).toEqual([true, true, true, false]);
    expect((await hit("test:other", 3, 60)).ok).toBe(true);
  });
});

describe("redirects", () => {
  it("only goes to paths on this site", () => {
    expect(safeLocalPath("/projects/p1?ok=1#ask")).toBe("/projects/p1?ok=1#ask");
    for (const bad of ["https://evil.example", "//evil.example", "/\\evil.example", "javascript:alert(1)", "evil.example", ""]) expect(safeLocalPath(bad)).toBe("/");
  });
});

describe("uploads read by FFmpeg", () => {
  it("refuses a playlist disguised as a song or photo", async () => {
    const evil = path.join(tmp, "song.mp3");
    fs.writeFileSync(evil, "#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\nhttp://169.254.169.254/latest/meta-data\n#EXT-X-ENDLIST\n");
    await expect(ffmpeg([...SAFE_INPUT, "-i", evil, "-t", "1", path.join(tmp, "out.wav")])).rejects.toThrow();
    const ok = path.join(tmp, "ok.mp3");
    execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", "sine=d=1", ok]);
    await ffmpeg([...SAFE_INPUT, "-i", ok, "-t", "1", path.join(tmp, "ok.wav")]);
  });
});
