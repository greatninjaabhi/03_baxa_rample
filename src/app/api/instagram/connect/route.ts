import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { requireUser } from "@/lib/server/auth";
import { connectState } from "@/lib/server/pipeline/social";
import { getPublishAdapter } from "@/lib/server/social/instagram";

export async function GET() {
  const { businessId } = await requireUser();
  const state = connectState(businessId);
  (await cookies()).set("ig_state", state, { httpOnly: true, sameSite: "lax", maxAge: 600, path: "/" });
  redirect(getPublishAdapter().authorizeUrl(state));
}
