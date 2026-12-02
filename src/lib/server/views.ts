// Read helpers for pages.
import { q } from "./db";
import { signedUrl } from "./storage";

export function fmtDate(d: Date | string | null | undefined): string {
  if (!d) return "";
  return new Date(d).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

/** A small (540px wide) copy of a photo, for cards and grids. */
export function thumbUrl(path: string | null | undefined) {
  return signedUrl(path, 3600, "small") ?? "";
}

export async function notifications(businessId: string, limit = 8) {
  return q<{ id: string; kind: string; message: string; link: string | null; created_at: Date }>(
    "SELECT * FROM notifications WHERE business_id = $1 ORDER BY created_at DESC LIMIT $2",
    [businessId, limit],
  );
}

export const STATUS_LABEL: Record<string, string> = {
  brief: "Planning",
  storyboard: "Plan ready",
  rendering: "Being made",
  qa: "Checking",
  assembling: "Finishing",
  held: "On hold",
  needs_review: "Needs attention",
  complete: "Ready",
  failed: "Stopped",
  not_posted: "Not posted",
  awaiting_approval: "Needs your OK",
  approved: "Will post soon",
  rejected: "Not posted",
  expired: "Expired",
  posted: "Posted",
};

export function badgeClass(status: string): string {
  if (["complete", "posted", "passed", "succeeded", "connected", "approved"].includes(status)) return "badge good";
  if (["failed", "rejected", "person_rejected", "expired", "needs_reconnect", "needs_review"].includes(status)) return "badge bad";
  if (["awaiting_approval", "held", "in_review", "pending", "borderline", "builtin"].includes(status)) return "badge warn";
  return "badge accent";
}
