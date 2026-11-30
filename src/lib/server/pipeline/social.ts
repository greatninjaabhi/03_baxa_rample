// Instagram connection (PRD Section 8.1; FR-31.25, FR-31.26).
import { config } from "../config";
import { audit, notify } from "../audit";
import { encrypt, hmac, randomToken, safeEqual } from "../crypto";
import { json, newId, q, UserError } from "../db";
import { liveConnection } from "../repo";
import { getPublishAdapter, isProfessional } from "../social/instagram";
import { requeueHeld } from "./publish";

export function connectState(businessId: string): string {
  const nonce = randomToken(12);
  return `${businessId}.${nonce}.${hmac(`ig:${businessId}:${nonce}`)}`;
}

export function verifyState(state: string, businessId: string): boolean {
  const [b, nonce, sig] = state.split(".");
  return b === businessId && Boolean(nonce && sig) && safeEqual(hmac(`ig:${b}:${nonce}`), sig);
}

export async function completeConnection(businessId: string, actor: string, code: string): Promise<void> {
  const acct = await getPublishAdapter().exchangeCode(code);
  if (!isProfessional(acct.accountType)) {
    throw new UserError(
      "This is a personal Instagram account. Publishing works only with professional accounts: in Instagram open Settings, then Account type and tools, then Switch to professional account, and connect again.",
    );
  }
  await q("UPDATE social_connections SET status = 'disconnected' WHERE business_id = $1 AND platform = 'instagram' AND status <> 'disconnected'", [businessId]);
  const id = newId("conn_");
  // Tokens are encrypted at rest and never sent to the browser or to Claude.
  await q(
    "INSERT INTO social_connections (id, business_id, platform, external_account_id, username, account_type, encrypted_token, scopes, status, expires_at) VALUES ($1,$2,'instagram',$3,$4,$5,$6,$7,'connected',$8)",
    [id, businessId, acct.accountId, acct.username, acct.accountType, encrypt(acct.token), json(acct.scopes), acct.expiresAt],
  );
  await requeueHeld(businessId);
  const { dueAgainIfOwnerFixable } = await import("./automation");
  await dueAgainIfOwnerFixable(businessId);
  await audit(actor, "instagram.connected", "social_connection", id, { username: acct.username, accountType: acct.accountType });
}

/**
 * Pre-production: when Instagram runs in demo mode, make sure a demo connection exists
 * so Automatic Mode can be tested without linking an account. Nothing reaches Instagram.
 */
export async function ensureTestConnection(businessId: string): Promise<boolean> {
  if (!config.preProduction || config.socialMode !== "mock") return false;
  const c = await liveConnection(businessId);
  if (c && c.status === "connected") return true;
  await completeConnection(businessId, "test-mode", "rample_test");
  return true;
}

export async function disconnect(businessId: string, actor: string): Promise<void> {
  const c = await liveConnection(businessId);
  if (!c) return;
  await q("UPDATE social_connections SET status = 'disconnected', encrypted_token = 'revoked' WHERE id = $1", [c.id]);
  // Disconnecting pauses Automatic Mode; videos waiting to post are held in the suite.
  await q("UPDATE business_profiles SET paused = true, settings_version = settings_version + 1 WHERE id = $1 AND automatic_mode_setting <> 'off'", [businessId]);
  await q(
    `UPDATE publish_jobs pj SET status = 'held', error = 'Instagram disconnected' FROM final_videos f JOIN projects p ON p.id = f.project_id
     WHERE pj.final_video_id = f.id AND p.business_id = $1 AND pj.status = 'queued'`,
    [businessId],
  );
  await notify(businessId, "disconnected", "Instagram was disconnected. Automatic Mode is paused and any waiting posts are held.", "/marketing");
  await audit(actor, "instagram.disconnected", "social_connection", c.id);
}

/** Periodic health check: a lapsed connection pauses Automatic Mode and notifies the owner. */
export async function checkConnections(): Promise<void> {
  const conns = await q<{ id: string; business_id: string; encrypted_token: string; expires_at: Date | null }>("SELECT * FROM social_connections WHERE status = 'connected'");
  for (const c of conns) {
    if (c.expires_at && new Date(c.expires_at).getTime() < Date.now()) {
      await q("UPDATE social_connections SET status = 'needs_reconnect' WHERE id = $1", [c.id]);
      await q("UPDATE business_profiles SET paused = true WHERE id = $1 AND automatic_mode_setting <> 'off'", [c.business_id]);
      await notify(c.business_id, "reconnect", "Your Instagram connection expired. Automatic Mode is paused until you reconnect.", "/marketing");
    }
  }
}
