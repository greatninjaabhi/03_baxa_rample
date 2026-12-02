// Fixed-window rate limits kept in the database, so they hold across serverless
// instances: sign-in attempts per address, and actions that spend money per account.
import { headers } from "next/headers";
import { q, UserError } from "./db";

export const LIMITS_PER_WINDOW = {
  /** Sign-in attempts from one address in 15 minutes. */
  loginPerIp: { limit: 10, windowS: 15 * 60 },
  /** Sign-in attempts for the account from anywhere in 15 minutes. */
  loginPerAccount: { limit: 30, windowS: 15 * 60 },
  /** Actions that call Claude, a video model or a voice, per account per hour. */
  costly: { limit: 60, windowS: 60 * 60 },
  /** Photo uploads (each is tagged by Claude) per account per hour. */
  photos: { limit: 300, windowS: 60 * 60 },
  /** New voice samples generated per account per hour (cached samples are free). */
  voiceSamples: { limit: 30, windowS: 60 * 60 },
} as const;

/** Counts one hit on `key` and returns whether it is still within the limit. */
export async function hit(key: string, limit: number, windowS: number): Promise<{ ok: boolean; retryInS: number }> {
  const rows = await q<{ count: number; left_s: number }>(
    `INSERT INTO rate_limits (key, window_start, count) VALUES ($1, now(), 1)
     ON CONFLICT (key) DO UPDATE SET
       count = CASE WHEN rate_limits.window_start < now() - ($2 || ' seconds')::interval THEN 1 ELSE rate_limits.count + 1 END,
       window_start = CASE WHEN rate_limits.window_start < now() - ($2 || ' seconds')::interval THEN now() ELSE rate_limits.window_start END
     RETURNING count, GREATEST(0, EXTRACT(EPOCH FROM (window_start + ($2 || ' seconds')::interval - now())))::int AS left_s`,
    [key.slice(0, 200), String(windowS)],
  );
  const r = rows[0];
  return { ok: Number(r.count) <= limit, retryInS: Number(r.left_s) };
}

export async function clear(key: string): Promise<void> {
  await q("DELETE FROM rate_limits WHERE key = $1", [key.slice(0, 200)]);
}

/** Throws a plain message when the limit is used up. */
export async function enforce(key: string, rule: { limit: number; windowS: number }, what: string): Promise<void> {
  const r = await hit(key, rule.limit, rule.windowS);
  if (!r.ok) throw new UserError(`Too many ${what}. Try again in ${Math.max(1, Math.ceil(r.retryInS / 60))} minute(s).`);
}

/** The caller's address as the hosting platform reports it (Vercel sets these headers itself). */
export async function clientIp(): Promise<string> {
  const h = await headers();
  return (h.get("x-vercel-forwarded-for") ?? h.get("x-real-ip") ?? h.get("x-forwarded-for") ?? "unknown").split(",")[0].trim() || "unknown";
}

/** For actions that spend money (Claude, video models, voices): at most LIMITS_PER_WINDOW.costly per hour. */
export async function limitCostly(userId: string): Promise<void> {
  await enforce(`costly:${userId}`, LIMITS_PER_WINDOW.costly, "requests that make or change videos in the last hour");
}
