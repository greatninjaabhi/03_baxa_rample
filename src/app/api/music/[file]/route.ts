// Rample's starter music, for the play buttons in the music picker and for Shotstack renders.
// Only the bundled track files are served.
import fs from "node:fs";
import path from "node:path";
import { STARTER_TRACKS } from "@/lib/core/music";

const ALLOWED = new Set(STARTER_TRACKS.map((t) => t.file));

export async function GET(_req: Request, { params }: { params: Promise<{ file: string }> }) {
  const { file } = await params;
  if (!ALLOWED.has(file)) return new Response("Not found", { status: 404 });
  const data = await fs.promises.readFile(path.join(process.cwd(), "assets", "music", file));
  return new Response(new Uint8Array(data), {
    headers: { "content-type": "audio/mpeg", "cache-control": "public, max-age=31536000, immutable", "access-control-allow-origin": "*", "accept-ranges": "none" },
  });
}
