import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/server/auth";
import { UserError } from "@/lib/server/db";
import { completeConnection, verifyState } from "@/lib/server/pipeline/social";

export async function GET(req: Request) {
  const { user, businessId } = await requireUser();
  const url = new URL(req.url);
  const jar = await cookies();
  const state = url.searchParams.get("state") ?? "";
  const code = url.searchParams.get("code") ?? "";
  let target = "/marketing?ok=" + encodeURIComponent("Instagram connected.");
  if (url.searchParams.get("error")) target = "/marketing?error=" + encodeURIComponent("Instagram connection was cancelled.");
  else if (!code || state !== jar.get("ig_state")?.value || !verifyState(state, businessId)) target = "/marketing?error=" + encodeURIComponent("The connection request expired. Try again.");
  else {
    try {
      await completeConnection(businessId, user.id, code);
    } catch (e) {
      if (!(e instanceof UserError)) console.error("[instagram] connect failed", e);
      target = "/marketing?error=" + encodeURIComponent(e instanceof UserError ? e.message : "Could not connect Instagram. Please try again.");
    }
  }
  jar.delete("ig_state");
  redirect(target);
}
