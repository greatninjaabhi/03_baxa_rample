// Read helpers for pages.
import { q } from "./db";
import { signedUrl } from "./storage";

export function fmtDate(d: Date | string | null | undefined): string {
  if (!d) return "";
  return new Date(d).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export function thumbUrl(path: string | null | undefined) {
  return signedUrl(path, 3600) ?? "";
}

export async function notifications(businessId: string, limit = 8) {
  return q<{ id: string; kind: string; message: string; link: string | null; created_at: Date }>(
    "SELECT * FROM notifications WHERE business_id = $1 ORDER BY created_at DESC LIMIT $2",
    [businessId, limit],
  );
}

export const STATUS_LABEL: Record<string, string> = {
  brief: "Brief",
  storyboard: "Storyboard",
  rendering: "Rendering",
  qa: "Checking the clips",
  assembling: "Assembling",
  held: "Held (Automatic Mode is off)",
  needs_review: "Needs your review",
  complete: "Complete",
  failed: "Stopped",
  not_posted: "Not posted",
  awaiting_approval: "Awaiting approval",
  approved: "Approved to post",
  rejected: "Not approved",
  expired: "Expired",
  posted: "Posted",
};

export function badgeClass(status: string): string {
  if (["complete", "posted", "passed", "succeeded", "connected", "approved"].includes(status)) return "badge good";
  if (["failed", "rejected", "person_rejected", "expired", "needs_reconnect", "needs_review"].includes(status)) return "badge bad";
  if (["awaiting_approval", "held", "in_review", "pending", "borderline", "builtin"].includes(status)) return "badge warn";
  return "badge accent";
}
