import { serveFile } from "@/lib/server/serve";
import { localPath, verifySignedUrl } from "@/lib/server/storage";

// Serves stored media through short-lived signed URLs.
export async function GET(req: Request, ctx: { params: Promise<{ path: string[] }> }) {
  const { path } = await ctx.params;
  const rel = path.map(decodeURIComponent).join("/");
  const url = new URL(req.url);
  if (!verifySignedUrl(rel, url.searchParams.get("exp"), url.searchParams.get("sig"))) return new Response("Link expired or invalid", { status: 403 });
  let file: string;
  try {
    file = await localPath(rel);
  } catch {
    return new Response("Not found", { status: 404 });
  }
  return serveFile(file, rel, req, url.searchParams.get("download") === "1");
}

