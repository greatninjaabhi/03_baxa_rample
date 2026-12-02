// Object storage: Supabase Storage when configured, local files otherwise
// (PRD Section 4). Media reach the browser only through signed URLs, and
// Instagram fetches a video through a short-lived public link that is revoked
// after publishing (Section 8.2).
import fs from "node:fs";
import path from "node:path";
import { config } from "./config";
import { hmac, randomToken, safeEqual } from "./crypto";
import { q } from "./db";

/** The project's base URL, also when an API URL (".../rest/v1", ".../storage/v1") was pasted. */
export function projectUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, "").replace(/\/(rest|storage|auth)\/v1$/, "");
}

/** SUPABASE_URL, else derived from a Supabase DATABASE_URL (pooler user "postgres.<ref>" or host "db.<ref>.supabase.co"). */
export function supabaseProjectUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.SUPABASE_URL?.trim()) return projectUrl(env.SUPABASE_URL);
  const db = env.DATABASE_URL ?? "";
  const ref = db.match(/\/\/postgres\.([a-z0-9]{20})[:@]/)?.[1] ?? db.match(/@db\.([a-z0-9]{20})\.supabase\.co/)?.[1];
  return ref ? `https://${ref}.supabase.co` : null;
}

const supabase = () => {
  const url = supabaseProjectUrl();
  return url && process.env.SUPABASE_SERVICE_ROLE_KEY
    ? { url, key: process.env.SUPABASE_SERVICE_ROLE_KEY.trim(), bucket: (process.env.SUPABASE_BUCKET || "rample-media").trim() }
    : null;
};

function safeRel(p: string): string {
  const norm = path.posix.normalize(p).replace(/^\/+/, "");
  if (norm.startsWith("..") || norm.includes("\0")) throw new Error("Invalid storage path");
  return norm;
}

function localFile(p: string): string {
  return path.join(config.storageDir, safeRel(p));
}

export function contentTypeFor(p: string): string {
  const ext = path.extname(p).toLowerCase();
  return (
    { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp", ".mp4": "video/mp4", ".mp3": "audio/mpeg", ".wav": "audio/wav", ".m4a": "audio/mp4" } as Record<string, string>
  )[ext] ?? "application/octet-stream";
}

export async function putFile(p: string, data: Buffer): Promise<string> {
  const rel = safeRel(p);
  const sb = supabase();
  if (sb) {
    const res = await fetch(`${sb.url}/storage/v1/object/${sb.bucket}/${rel}`, {
      method: "POST",
      headers: { apikey: sb.key, Authorization: `Bearer ${sb.key}`, "Content-Type": contentTypeFor(rel), "x-upsert": "true" },
      body: new Uint8Array(data),
    });
    if (!res.ok) throw new Error(`Storage upload failed: ${res.status} ${await res.text()}`);
  }
  // Always keep a local copy: assembly and ffprobe read local files.
  const f = localFile(rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, data);
  return rel;
}

export async function putLocalFile(p: string, sourceFile: string): Promise<string> {
  return putFile(p, fs.readFileSync(sourceFile));
}

/** A local filesystem path for the object (downloaded from Supabase into the cache if needed). */
export async function localPath(p: string): Promise<string> {
  const f = localFile(p);
  if (fs.existsSync(f)) return f;
  const sb = supabase();
  if (!sb) throw new Error(`Missing media file ${p}`);
  const res = await fetch(`${sb.url}/storage/v1/object/authenticated/${sb.bucket}/${safeRel(p)}`, { headers: { apikey: sb.key, Authorization: `Bearer ${sb.key}` } });
  if (!res.ok) throw new Error(`Storage download failed: ${res.status}`);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, Buffer.from(await res.arrayBuffer()));
  return f;
}

export async function readFile(p: string): Promise<Buffer> {
  return fs.readFileSync(await localPath(p));
}

export async function removeFile(p: string | null | undefined): Promise<void> {
  if (!p) return;
  const rel = safeRel(p);
  fs.rmSync(localFile(rel), { force: true });
  const sb = supabase();
  if (sb) {
    await fetch(`${sb.url}/storage/v1/object/${sb.bucket}`, {
      method: "DELETE",
      headers: { apikey: sb.key, Authorization: `Bearer ${sb.key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ prefixes: [rel] }),
    }).catch(() => undefined);
  }
}

/**
 * Signed URL for the dashboard (served by /api/media). The expiry is rounded to a
 * fixed window, so the same file gets the same URL on every page refresh and the
 * browser reuses its cached copy instead of downloading it again. A link stays
 * valid for at least ttlSeconds and at most twice that.
 */
export function signedUrl(p: string | null | undefined, ttlSeconds = 3600, size?: "small"): string | null {
  if (!p) return null;
  const rel = safeRel(p);
  const exp = stableExpiry(ttlSeconds);
  const sig = hmac(`media:${rel}:${exp}`);
  return `/api/media/${rel.split("/").map(encodeURIComponent).join("/")}?exp=${exp}&sig=${sig}${size === "small" ? "&size=small" : ""}`;
}

export function stableExpiry(ttlSeconds: number, nowMs = Date.now()): number {
  const window = Math.max(60, Math.floor(ttlSeconds));
  return (Math.floor(nowMs / 1000 / window) + 2) * window;
}

export function verifySignedUrl(rel: string, exp: string | null, sig: string | null): boolean {
  if (!exp || !sig) return false;
  if (Number(exp) < Math.floor(Date.now() / 1000)) return false;
  return safeEqual(hmac(`media:${safeRel(rel)}:${exp}`), sig);
}

/** Short-lived public link (Instagram fetches the video from it). */
export async function createPublicLink(p: string, ttlSeconds = 3600): Promise<{ token: string; url: string }> {
  const token = randomToken(24);
  await q("INSERT INTO public_links (token, path, expires_at) VALUES ($1, $2, now() + ($3 || ' seconds')::interval)", [token, safeRel(p), String(ttlSeconds)]);
  return { token, url: `${config.appUrl}/api/public/${token}` };
}

export async function resolvePublicLink(token: string): Promise<string | null> {
  const rows = await q<{ path: string }>("SELECT path FROM public_links WHERE token = $1 AND revoked_at IS NULL AND expires_at > now()", [token]);
  return rows[0]?.path ?? null;
}

export async function revokePublicLink(token: string | null | undefined): Promise<void> {
  if (token) await q("UPDATE public_links SET revoked_at = now() WHERE token = $1", [token]);
}

/** Signed Supabase URLs, reused while still valid so a cached redirect keeps pointing at the same address. */
const directCache = new Map<string, { url: string; until: number }>();

/**
 * A short-lived URL straight to Supabase Storage, so the file goes from Supabase to
 * the browser without passing through (and being billed by) this server.
 * null when Supabase is not configured or the object does not exist.
 */
export async function directUrl(p: string, validUntil: number, download?: string): Promise<string | null> {
  const sb = supabase();
  if (!sb) return null;
  const rel = safeRel(p);
  const key = `${rel}|${validUntil}`;
  const now = Math.floor(Date.now() / 1000);
  let hit = directCache.get(key);
  if (!hit || hit.until <= now) {
    const expiresIn = Math.max(60, validUntil - now + 600);
    const res = await fetch(`${sb.url}/storage/v1/object/sign/${sb.bucket}/${rel.split("/").map(encodeURIComponent).join("/")}`, {
      method: "POST",
      headers: { apikey: sb.key, Authorization: `Bearer ${sb.key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ expiresIn }),
    }).catch(() => null);
    if (!res?.ok) return null;
    const body = (await res.json().catch(() => null)) as { signedURL?: string; signedUrl?: string } | null;
    const signed = body?.signedURL ?? body?.signedUrl;
    if (!signed) return null;
    hit = { url: signed.startsWith("http") ? signed : `${sb.url}/storage/v1${signed.startsWith("/") ? "" : "/"}${signed}`, until: now + expiresIn - 300 };
    if (directCache.size > 2000) directCache.clear();
    directCache.set(key, hit);
  }
  return download ? `${hit.url}${hit.url.includes("?") ? "&" : "?"}download=${encodeURIComponent(download)}` : hit.url;
}

/** Whether the object exists (in Supabase when configured, else on disk). */
export async function fileExists(p: string): Promise<boolean> {
  const rel = safeRel(p);
  if (fs.existsSync(localFile(rel))) return true;
  const sb = supabase();
  if (!sb) return false;
  const res = await fetch(`${sb.url}/storage/v1/object/authenticated/${sb.bucket}/${rel}`, { method: "HEAD", headers: { apikey: sb.key, Authorization: `Bearer ${sb.key}` } }).catch(() => null);
  return Boolean(res?.ok);
}

export function absoluteUrl(relative: string): string {
  return `${config.appUrl}${relative}`;
}
