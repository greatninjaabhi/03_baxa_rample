// Notifications outside the app (PRD v4 AM4-10). In-app notifications stay in
// the notifications table; this step emails the events an owner must act on.
// Links open the app (login required); there is no one-click approval (Q6).
import { LIMITS } from "../../core/vocab";
import { notify } from "../audit";
import { config } from "../config";
import { newId, q } from "../db";
import { getEmailTransport, isValidEmail } from "../email";

export type EmailGroup = "approvals" | "problems" | "posted";

/** Which in-app notification kinds are emailed, and in which preference group. */
export const EMAIL_EVENTS: Record<string, { group: EmailGroup; subject: string }> = {
  awaiting_approval: { group: "approvals", subject: "A video is waiting for your approval" },
  approval_reminder: { group: "approvals", subject: "Reminder: a video expires in 2 days" },
  plan_ready: { group: "approvals", subject: "Your next video's plan is ready" },
  run_skipped: { group: "problems", subject: "This week's video needs something from you" },
  run_failed: { group: "problems", subject: "This week's video could not be made" },
  held: { group: "problems", subject: "A video was held instead of posted" },
  publish_failed: { group: "problems", subject: "Posting to Instagram failed" },
  reconnect: { group: "problems", subject: "Reconnect Instagram: Automatic Mode is paused" },
  disconnected: { group: "problems", subject: "Instagram was disconnected" },
  voice_failed: { group: "problems", subject: "A voiceover could not be generated" },
  posted: { group: "posted", subject: "Your video is live on Instagram" },
};

export const EMAIL_GROUP_LABEL: Record<EmailGroup, string> = {
  approvals: "Videos waiting for my approval (and the reminder before they expire)",
  problems: "Problems I can fix: skipped runs, held videos, Instagram, voiceover",
  posted: "Each video that posts (with the link)",
};

const MAX_ATTEMPTS = 3;

interface PendingRow {
  id: string;
  business_id: string;
  kind: string;
  message: string;
  link: string | null;
  created_at: Date;
  notify_email: string;
  notify_prefs: Partial<Record<EmailGroup, boolean>>;
  name: string;
}

function linkFor(link: string | null): string {
  if (!link) return `${config.appUrl}/dashboard`;
  return /^https?:\/\//.test(link) ? link : `${config.appUrl}${link}`;
}

function render(n: PendingRow, subject: string) {
  const url = linkFor(n.link);
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const text = `${n.message}\n\nOpen Rample: ${url}\n(You need to sign in.)\n\nYou get this email because alerts are on for ${n.name || "your business"}. Change them on the Marketing page.`;
  const html = `<p>${esc(n.message)}</p><p><a href="${esc(url)}">Open Rample</a> (you need to sign in)</p><p style="color:#666;font-size:12px">You get this email because alerts are on for ${esc(n.name || "your business")}. Change them on the Marketing page.</p>`;
  return { subject: `${subject}${n.name ? ` · ${n.name}` : ""}`, text, html };
}

async function record(n: PendingRow, status: "sent" | "failed" | "skipped", error: string | null, attempt: number, now: Date) {
  await q("INSERT INTO notification_deliveries (id, notification_id, channel, recipient, status, attempt, error, sent_at) VALUES ($1,$2,'email',$3,$4,$5,$6,$7)", [
    newId("nd_"), n.id, n.notify_email, status, attempt, error, status === "sent" ? now : null,
  ]);
}

/**
 * Sends each pending notification at most once. A provider failure is retried
 * on later ticks (3 attempts), then shown on Ops; it never breaks the tick.
 * Rate limit: no more than one email per owner per event kind per day.
 */
export async function deliverNotifications(now = new Date()): Promise<number> {
  const rows = await q<PendingRow>(
    `SELECT n.id, n.business_id, n.kind, n.message, n.link, n.created_at, b.notify_email, b.notify_prefs, b.name
     FROM notifications n JOIN business_profiles b ON b.id = n.business_id
     WHERE n.email_state = 'pending' ORDER BY n.created_at LIMIT 25`,
  );
  const transport = getEmailTransport();
  let sent = 0;
  for (const n of rows) {
    const ev = EMAIL_EVENTS[n.kind];
    const skip = async (why: string) => {
      await q("UPDATE notifications SET email_state = 'skipped' WHERE id = $1", [n.id]);
      if (ev) await record(n, "skipped", why, 0, now);
    };
    if (!ev) {
      await q("UPDATE notifications SET email_state = 'skipped' WHERE id = $1", [n.id]);
      continue;
    }
    // The account email (test@rample.ai) is a placeholder and is never used as a default.
    if (!isValidEmail(n.notify_email ?? "")) {
      await skip("no alert email address is saved");
      continue;
    }
    if (n.notify_prefs?.[ev.group] === false) {
      await skip(`email for "${ev.group}" is turned off`);
      continue;
    }
    if (!transport) {
      await skip("no email provider is configured (RESEND_API_KEY)");
      continue;
    }
    const recent = await q(
      `SELECT 1 FROM notification_deliveries d JOIN notifications n2 ON n2.id = d.notification_id
       WHERE n2.business_id = $1 AND n2.kind = $2 AND d.status = 'sent' AND d.sent_at > $3 LIMIT 1`,
      [n.business_id, n.kind, new Date(now.getTime() - 86_400_000)],
    );
    if (recent.length) {
      await skip("rate limit: one email per event kind per day");
      continue;
    }
    const attempts = (await q<{ n: number }>("SELECT COUNT(*)::int AS n FROM notification_deliveries WHERE notification_id = $1 AND status = 'failed'", [n.id]))[0].n + 1;
    try {
      const m = render(n, ev.subject);
      await transport.send({ to: n.notify_email.trim(), ...m });
      await q("UPDATE notifications SET email_state = 'sent' WHERE id = $1", [n.id]);
      await record(n, "sent", null, attempts, now);
      sent++;
    } catch (e) {
      await record(n, "failed", String(e).slice(0, 500), attempts, now);
      if (attempts >= MAX_ATTEMPTS) await q("UPDATE notifications SET email_state = 'failed' WHERE id = $1", [n.id]);
    }
  }
  return sent;
}

/** The reminder fires once, 2 days before a Review-first video expires (day 5 of 7). */
export async function sendExpiryReminders(now = new Date()): Promise<number> {
  const before = new Date(now.getTime() + (LIMITS.reviewFirstExpiryDays - LIMITS.reminderDayOfExpiry) * 86_400_000);
  const rows = await q<{ id: string; project_id: string; business_id: string; expires_at: Date }>(
    `UPDATE final_videos f SET reminder_sent_at = $1 FROM projects p
     WHERE p.id = f.project_id AND f.publish_state = 'awaiting_approval' AND f.reminder_sent_at IS NULL AND f.expires_at IS NOT NULL
       AND f.expires_at <= $2 AND f.expires_at > $1
     RETURNING f.id, f.project_id, p.business_id, f.expires_at`,
    [now, before],
  );
  for (const r of rows) await notify(r.business_id, "approval_reminder", "A video is still waiting for your approval and expires in 2 days. Give it a thumbs up to post it.", `/projects/${r.project_id}`);
  return rows.length;
}
