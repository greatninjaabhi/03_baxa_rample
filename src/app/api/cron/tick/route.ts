import { safeEqual } from "@/lib/server/crypto";
import { tick } from "@/lib/server/jobs";

export const maxDuration = 300;

// Scheduled trigger for hosted deployments: vercel.json runs it daily (Hobby limit)
// and .github/workflows/cron-tick.yml calls it every 5 minutes.
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  const auth = req.headers.get("authorization") ?? "";
  if (!secret || !safeEqual(auth, `Bearer ${secret}`)) return new Response("Unauthorized", { status: 401 });
  return Response.json(await tick());
}
