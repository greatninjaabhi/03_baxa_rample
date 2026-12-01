import { after } from "next/server";
import { kick, kickAuthorized, KICK_WINDOW_MS } from "@/lib/server/drive";

export const maxDuration = 300;
export const dynamic = "force-dynamic";

// Called once a minute by the database's scheduler (db/supabase/scheduler.sql).
// Answers at once, then starts due runs and keeps in-flight work moving for
// most of the minute (src/lib/server/drive.ts).
async function handle(req: Request) {
  const started = Date.now();
  if (!(await kickAuthorized(req.headers.get("authorization") ?? ""))) return new Response("Unauthorized", { status: 401 });
  after(() => kick(started + KICK_WINDOW_MS).then(() => undefined, (e) => console.error("[kick] failed", e)));
  return Response.json({ kicked: true }, { status: 202 });
}

export const GET = handle;
export const POST = handle;
