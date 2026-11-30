import fs from "node:fs";
import { contentTypeFor } from "./storage";

export function serveFile(file: string, rel: string, req: Request, download = false): Response {
  const stat = fs.statSync(file);
  const headers: Record<string, string> = { "Content-Type": contentTypeFor(rel), "Accept-Ranges": "bytes", "Cache-Control": "private, max-age=300" };
  if (download) headers["Content-Disposition"] = `attachment; filename="${rel.split("/").pop()}"`;
  const range = req.headers.get("range")?.match(/bytes=(\d*)-(\d*)/);
  if (range) {
    const start = range[1] ? Number(range[1]) : 0;
    const end = range[2] ? Math.min(Number(range[2]), stat.size - 1) : stat.size - 1;
    if (start >= stat.size || start > end) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${stat.size}` } });
    const body = fs.readFileSync(file).subarray(start, end + 1);
    return new Response(body, { status: 206, headers: { ...headers, "Content-Range": `bytes ${start}-${end}/${stat.size}`, "Content-Length": String(body.length) } });
  }
  return new Response(fs.readFileSync(file), { headers: { ...headers, "Content-Length": String(stat.size) } });
}
