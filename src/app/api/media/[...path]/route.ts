import fs from "node:fs";
import path from "node:path";
import { serveFile } from "@/lib/server/serve";
import { directUrl, fileExists, localPath, putLocalFile, verifySignedUrl } from "@/lib/server/storage";
import { ffmpeg, SAFE_INPUT, tmpDir } from "@/lib/server/media/ffmpeg";

// Serves stored media through signed URLs. With Supabase Storage configured, it
// answers with a redirect to a short-lived Supabase URL, so the file itself never
// passes through this server. size=small serves a small preview of a photo, made
// once and then kept in storage.
export async function GET(req: Request, ctx: { params: Promise<{ path: string[] }> }) {
  const { path: parts } = await ctx.params;
  let rel = parts.map(decodeURIComponent).join("/");
  const url = new URL(req.url);
  const exp = url.searchParams.get("exp");
  if (!verifySignedUrl(rel, exp, url.searchParams.get("sig"))) return new Response("Link expired or invalid", { status: 403 });
  const download = url.searchParams.get("download") === "1";

  if (url.searchParams.get("size") === "small" && /\.(jpe?g|png|webp)$/i.test(rel)) {
    rel = await smallVersion(rel).catch(() => rel);
  }

  const now = Math.floor(Date.now() / 1000);
  const direct = await directUrl(rel, Number(exp), download ? rel.split("/").pop() : undefined).catch(() => null);
  if (direct) {
    return new Response(null, {
      status: 302,
      headers: { Location: direct, "Cache-Control": `private, max-age=${Math.max(0, Math.min(Number(exp) - now, 3600))}` },
    });
  }

  let file: string;
  try {
    file = await localPath(rel);
  } catch {
    return new Response("Not found", { status: 404 });
  }
  return serveFile(file, rel, req, download);
}

const SMALL_WIDTH = 540;

/** The path of a small copy of a photo (540px wide), made on first request. */
async function smallVersion(rel: string): Promise<string> {
  const png = /\.png$/i.test(rel);
  const small = `thumbs/${SMALL_WIDTH}/${rel.replace(/\.(jpe?g|png|webp)$/i, png ? ".png" : ".jpg")}`;
  if (await fileExists(small)) return small;
  const src = await localPath(rel);
  const dir = tmpDir("rample-thumb-");
  try {
    const out = path.join(dir, png ? "t.png" : "t.jpg");
    await ffmpeg([...SAFE_INPUT, "-i", src, "-vf", `scale='min(${SMALL_WIDTH},iw)':-2`, "-frames:v", "1", ...(png ? [] : ["-q:v", "4"]), out], 30_000);
    await putLocalFile(small, out);
    return small;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
