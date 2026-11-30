// Runtime configuration. Keys live only in the server environment and are never
// sent to the browser or to Claude (PRD Section 5.4, NFR Security).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const config = {
  get appUrl() {
    const vercel = process.env.VERCEL_PROJECT_PRODUCTION_URL;
    return (process.env.APP_URL || (vercel ? `https://${vercel}` : "http://localhost:3000")).replace(/\/$/, "");
  },
  /** live: call Claude. mock: deterministic local generator (no key needed). */
  get aiMode(): "live" | "mock" {
    if (process.env.AI_MODE === "mock") return "mock";
    if (process.env.AI_MODE === "live") return "live";
    return process.env.ANTHROPIC_API_KEY ? "live" : "mock";
  },
  get claudeModel() {
    return process.env.CLAUDE_MODEL ?? "claude-opus-5-5";
  },
  get socialMode(): "live" | "mock" {
    if (process.env.SOCIAL_MODE === "live") return "live";
    if (process.env.SOCIAL_MODE === "mock") return "mock";
    return process.env.INSTAGRAM_APP_ID && process.env.INSTAGRAM_APP_SECRET ? "live" : "mock";
  },
  get storageDir() {
    if (process.env.STORAGE_DIR) return process.env.STORAGE_DIR;
    // Serverless hosts (Vercel) only allow writes under /tmp; Supabase Storage is the durable copy there.
    return process.env.VERCEL ? path.join(os.tmpdir(), "rample-storage") : path.join(process.cwd(), "data", "storage");
  },
  get secret() {
    const s = process.env.APP_SECRET;
    if (s && s.length >= 16) return s;
    if (process.env.NODE_ENV === "production") throw new Error("APP_SECRET (16+ chars) is required in production");
    return "dev-only-insecure-secret-change-me";
  },
  get fontPath() {
    if (process.env.FONT_PATH) return process.env.FONT_PATH;
    const system = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf";
    return fs.existsSync(system) ? system : path.join(process.cwd(), "assets", "fonts", "DejaVuSans-Bold.ttf");
  },
  /**
   * Pre-production test mode (on unless PRE_PRODUCTION=false). Automatic Mode can be
   * tested on demand with nothing extra: no Instagram linking (a demo connection is used
   * while Instagram is in demo mode), no consent screen, no weekly cap, no 24-hour gap
   * between posts, and no Rample reviewer step before Auto-post.
   */
  get preProduction() {
    return process.env.PRE_PRODUCTION !== "false";
  },
  get workerInProcess() {
    if (process.env.RUN_WORKER_IN_PROCESS) return process.env.RUN_WORKER_IN_PROCESS !== "false";
    return !process.env.VERCEL;
  },
};
