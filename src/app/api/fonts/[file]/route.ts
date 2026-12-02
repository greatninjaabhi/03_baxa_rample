// The caption fonts, for the live preview in the browser and for Shotstack renders.
// Only the bundled font files are served.
import fs from "node:fs";
import path from "node:path";
import { FONTS, fontFile } from "@/lib/core/caption-style";

const ALLOWED = new Set(FONTS.map((f) => fontFile(f)));

export async function GET(_req: Request, { params }: { params: Promise<{ file: string }> }) {
  const { file } = await params;
  if (!ALLOWED.has(file)) return new Response("Not found", { status: 404 });
  const data = await fs.promises.readFile(path.join(process.cwd(), "assets", "fonts", file));
  return new Response(new Uint8Array(data), {
    headers: { "content-type": "font/ttf", "cache-control": "public, max-age=31536000, immutable", "access-control-allow-origin": "*" },
  });
}
