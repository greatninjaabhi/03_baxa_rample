import { serveFile } from "@/lib/server/serve";
import { localPath, resolvePublicLink } from "@/lib/server/storage";

// Short-lived public link used by Instagram and providers to fetch media; revoked after use.
export async function GET(req: Request, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  const rel = await resolvePublicLink(token);
  if (!rel) return new Response("Link expired", { status: 404 });
  try {
    return serveFile(await localPath(rel), rel, req);
  } catch {
    return new Response("Not found", { status: 404 });
  }
}
