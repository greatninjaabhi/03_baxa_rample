import { after } from "next/server";
import { safeEqual } from "@/lib/server/crypto";
import { driveAndChain, FUNCTION_BUDGET_MS, MAX_HOPS } from "@/lib/server/drive";

export const maxDuration = 300;
export const dynamic = "force-dynamic";

// One hop of the post-approval driver (src/lib/server/drive.ts): answers at
// once, then keeps the project's render moving in the background.
export async function GET(req: Request) {
  const started = Date.now();
  const secret = process.env.CRON_SECRET;
  const auth = req.headers.get("authorization") ?? "";
  if (!secret || !safeEqual(auth, `Bearer ${secret}`)) return new Response("Unauthorized", { status: 401 });
  const url = new URL(req.url);
  const projectId = url.searchParams.get("project") ?? "";
  const hop = Number(url.searchParams.get("hop") ?? 0);
  if (!/^proj_[\w-]+$/.test(projectId) || !Number.isInteger(hop) || hop < 0 || hop >= MAX_HOPS) return new Response("Bad request", { status: 400 });
  after(() => driveAndChain(projectId, hop, started + FUNCTION_BUDGET_MS));
  return Response.json({ driving: projectId, hop }, { status: 202 });
}
