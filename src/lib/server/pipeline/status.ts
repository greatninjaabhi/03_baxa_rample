// "This week" status for the owner (PRD v4 AM4-9): what happens next, in plain words.
import { skipInfo } from "../../core/automation-rules";
import { effectiveSlots, fmtInZone, slotLabel } from "../../core/schedule";
import { isValidEmail } from "../email";
import { maybe, q } from "../db";
import { getBusiness } from "../repo";
import { measuredLeadHours } from "./automation";

export interface StatusLine {
  text: string;
  link?: string;
  linkLabel?: string;
  tone: "good" | "warn" | "bad" | "muted";
}

export interface WeekStatus {
  next: StatusLine;
  last: StatusLine | null;
  waiting: StatusLine | null;
  email: StatusLine | null;
  schedule: string;
}

export async function weekStatus(businessId: string, now = new Date()): Promise<WeekStatus> {
  const b = await getBusiness(businessId);
  const tz = b.timezone || "America/Chicago";
  const slots = effectiveSlots(b.post_slots, b.weekly_video_cap);
  const schedule = slots.length ? `Posts ${slots.map(slotLabel).join(", ")} (${tz.replace(/_/g, " ")})` : `Posts as soon as each video is ready (${tz.replace(/_/g, " ")})`;
  const lastRun = await maybe<{ id: string; status: string; outcome: string | null; skip_code: string | null; created_at: Date; finished_at: Date | null; project_id: string | null; target_post_at: Date | null }>(
    "SELECT * FROM automation_runs WHERE business_id = $1 ORDER BY created_at DESC LIMIT 1",
    [businessId],
  );

  let next: StatusLine;
  if (b.automatic_mode_setting === "off") next = { text: "Off", tone: "muted" };
  else if (b.paused) next = { text: "Paused", tone: "warn", link: "/marketing", linkLabel: "Resume" };
  else if (b.retry_kind === "owner_fixable" && lastRun?.skip_code) {
    const info = skipInfo(lastRun.skip_code);
    next = { text: `Waiting for you: ${info.message.replace(/^No video[^:]*:\s*/, "")}`, tone: "bad", link: info.link, linkLabel: info.linkLabel };
  } else if (b.next_run_at) {
    const lead = slots.length ? await measuredLeadHours(businessId) : 0;
    const postAt = new Date(new Date(b.next_run_at).getTime() + lead * 3_600_000);
    next = { text: slots.length ? `Next video posts ${fmtInZone(postAt, tz)}` : `Next video is made ${fmtInZone(b.next_run_at, tz)} and posts when ready`, tone: "good" };
  } else next = { text: "Not scheduled yet", tone: "muted" };
  if (lastRun && ["running", "scheduled"].includes(lastRun.status) && !lastRun.outcome) {
    next = { text: `A video is being made now${lastRun.target_post_at ? `; it posts ${fmtInZone(lastRun.target_post_at, tz)}` : ""}`, tone: "good", link: lastRun.project_id ? `/projects/${lastRun.project_id}` : undefined, linkLabel: lastRun.project_id ? "Open it" : undefined };
  }

  let last: StatusLine | null = null;
  if (lastRun) {
    const when = fmtInZone(lastRun.created_at, tz);
    if (lastRun.outcome === "skipped" || lastRun.outcome === "error") {
      const info = skipInfo(lastRun.skip_code);
      last = { text: `${when}: ${info.message}`, link: info.link, linkLabel: info.linkLabel, tone: info.category === "owner_fixable" ? "bad" : "warn" };
    } else if (lastRun.outcome === "posted") last = { text: `${when}: posted to Instagram.`, link: lastRun.project_id ? `/projects/${lastRun.project_id}` : undefined, linkLabel: "Open it", tone: "good" };
    else if (lastRun.outcome === "cancelled") last = { text: `${when}: cancelled because Automatic Mode was turned off.`, tone: "muted" };
    else if (lastRun.outcome) last = { text: `${when}: ${lastRun.outcome.replace(/_/g, " ")}.`, link: lastRun.project_id ? `/projects/${lastRun.project_id}` : undefined, linkLabel: "Open it", tone: "muted" };
    else if (lastRun.status === "awaiting_plan") last = { text: `${when}: the plan is ready for your approval.`, link: lastRun.project_id ? `/projects/${lastRun.project_id}` : undefined, linkLabel: "Review the plan", tone: "warn" };
  }

  const waitingRows = await q<{ project_id: string; expires_at: Date | null }>(
    `SELECT f.project_id, f.expires_at FROM final_videos f JOIN projects p ON p.id = f.project_id
     WHERE p.business_id = $1 AND p.deleted_at IS NULL AND f.publish_state = 'awaiting_approval' ORDER BY f.expires_at NULLS LAST`,
    [businessId],
  );
  const waiting = waitingRows.length
    ? { text: `${waitingRows.length} video${waitingRows.length === 1 ? " is" : "s are"} waiting for your approval${waitingRows[0].expires_at ? `; the first expires ${fmtInZone(waitingRows[0].expires_at, tz)}` : ""}.`, link: `/projects/${waitingRows[0].project_id}`, linkLabel: "Review it", tone: "warn" as const }
    : null;
  const email = isValidEmail(b.notify_email) ? null : { text: "Add an email address to get alerts.", link: "/marketing#alerts", linkLabel: "Add one", tone: "warn" as const };
  return { next, last, waiting, email, schedule };
}
