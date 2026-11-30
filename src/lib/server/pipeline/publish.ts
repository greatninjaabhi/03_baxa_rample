// Final checks and the publish queue (PRD Sections 7.6, 8.2; FR-31.22, FR-31.27 to FR-31.31).
import { allPassed, type NamedCheck } from "../../core/automation-rules";
import { describeUnsupported, validateFacts } from "../../core/facts";
import { LIMITS } from "../../core/vocab";
import { audit, logCheck, notify } from "../audit";
import { config } from "../config";
import { decrypt } from "../crypto";
import { json, maybe, newId, one, q } from "../db";
import { factSourcesFor, getBusiness, liveConnection } from "../repo";
import { getPublishAdapter } from "../social/instagram";
import { createPublicLink, revokePublicLink } from "../storage";
import type { FinalVideo } from "./assemble";
import { fmtUsd, projectCosts } from "../usage";
import { getScenes, type Project } from "./storyboard";

export type PublishMode = "auto_post" | "review_first" | "manual";

export async function runFinalChecks(fvId: string, mode: PublishMode, human: { passed: boolean; detail: string }, now = new Date()): Promise<NamedCheck[]> {
  const fv = await one<FinalVideo>("SELECT * FROM final_videos WHERE id = $1", [fvId]);
  const p = await one<Project>("SELECT * FROM projects WHERE id = $1", [fv.project_id]);
  const b = await getBusiness(p.business_id);
  const scenes = await getScenes(fv.storyboard_version_id);
  const checks: NamedCheck[] = [];
  checks.push({ name: "human", ...human });
  checks.push({
    name: "technical",
    passed: fv.technical_check_status === "passed" || fv.technical_check_status === "person_approved",
    detail: `technical check ${fv.technical_check_status}`,
  });
  // Facts are re-checked against promotions valid at post time.
  const sources = await factSourcesFor(p.business_id, p.origin === "auto" ? { today: now.toISOString().slice(0, 10) } : { ownerPrompt: p.original_prompt, clarifyingAnswer: p.clarifying_answer, today: now.toISOString().slice(0, 10) });
  const videoFacts = validateFacts(scenes.flatMap((s) => [{ field: `scene ${s.scene_order} voiceover`, text: s.voiceover }, { field: `scene ${s.scene_order} on-screen text`, text: s.on_screen_text }]), sources);
  checks.push({ name: "fact_validator", passed: videoFacts.ok, detail: videoFacts.ok ? "every fact has a current source" : describeUnsupported(videoFacts.unsupported) });
  const capFacts = validateFacts([{ field: "caption", text: fv.caption }, { field: "hashtags", text: fv.hashtags.join(" ") }], sources);
  checks.push({ name: "caption", passed: capFacts.ok, detail: capFacts.ok ? "caption facts have a current source" : describeUnsupported(capFacts.unsupported) });
  const badConsent = await q(
    `SELECT a.id FROM scenes s JOIN assets a ON a.id = s.background_asset_id
     WHERE s.storyboard_version_id = $1 AND ((a.customer_face AND NOT a.consent) OR a.deleted_at IS NOT NULL)`,
    [fv.storyboard_version_id],
  );
  checks.push({ name: "consent", passed: badConsent.length === 0, detail: badConsent.length ? "a scene uses a customer-face photo without consent, or a deleted photo" : "consent flags OK" });
  const conn = await liveConnection(p.business_id);
  let account = { passed: false, detail: "Instagram is not connected" };
  if (conn && conn.status === "connected") {
    const adapter = getPublishAdapter();
    const token = decrypt(conn.encrypted_token);
    const acct = await adapter.checkAccount(token);
    if (!acct.healthy) account = { passed: false, detail: "Instagram connection needs reconnecting" };
    else if (!acct.professional) account = { passed: false, detail: "Instagram account is not a professional account" };
    else {
      const lim = await adapter.publishingLimit(token, conn.external_account_id).catch(() => null);
      account = lim && lim.used < lim.total ? { passed: true, detail: `publishing limit ${lim.used}/${lim.total}` } : { passed: false, detail: lim ? `publishing limit reached (${lim.used}/${lim.total})` : "could not read the publishing limit" };
    }
  }
  checks.push({ name: "account", ...account });
  if (mode === "manual") {
    checks.push({ name: "owner_limits", passed: true, detail: "manual post by the owner" });
  } else {
    const problems: string[] = [];
    if (b.paused) problems.push("Automatic Mode is paused");
    const weekAgo = new Date(now.getTime() - 7 * 86_400_000);
    const posted = await q<{ published_at: Date }>(
      `SELECT pj.published_at FROM publish_jobs pj JOIN final_videos f ON f.id = pj.final_video_id JOIN projects pr ON pr.id = f.project_id
       WHERE pr.business_id = $1 AND pr.origin = 'auto' AND pj.status = 'published' ORDER BY pj.published_at DESC`,
      [p.business_id],
    );
    const test = config.preProduction; // pre-production test mode: no weekly cap or 24-hour gap
    if (!test && posted.filter((x) => new Date(x.published_at) >= weekAgo).length >= b.weekly_video_cap) problems.push(`weekly cap of ${b.weekly_video_cap} reached`);
    if (!test && posted[0] && now.getTime() - new Date(posted[0].published_at).getTime() < LIMITS.minHoursBetweenAutoPosts * 3_600_000) problems.push("less than 24 hours since the last automatic post");
    checks.push({ name: "owner_limits", passed: problems.length === 0, detail: problems.join("; ") || "within pause, weekly cap, and gap limits" });
  }
  checks.push({ name: "disclosure", passed: true, detail: "the AI-generated flag (is_ai_generated) is set on every post and enforced by the database" });
  for (const c of checks) await logCheck({ finalVideoId: fvId, runId: p.run_id }, c.name, c.passed, c.detail);
  return checks;
}

/**
 * Queues a post if every check passes; otherwise holds the video as
 * "Awaiting approval" with the reason logged and the owner notified.
 */
export async function approveForPosting(fvId: string, mode: PublishMode, human: { passed: boolean; detail: string; by: string }): Promise<{ queued: boolean; checks: NamedCheck[] }> {
  const fv = await one<FinalVideo>("SELECT * FROM final_videos WHERE id = $1", [fvId]);
  const p = await one<Project>("SELECT * FROM projects WHERE id = $1", [fv.project_id]);
  const checks = await runFinalChecks(fvId, mode, human);
  if (!allPassed(checks)) {
    const reason = checks.filter((c) => !c.passed).map((c) => `${c.name}: ${c.detail}`).join("; ");
    await q("UPDATE final_videos SET publish_state = 'awaiting_approval', held_reason = $2, expires_at = COALESCE(expires_at, now() + interval '7 days') WHERE id = $1", [fvId, reason]);
    if (p.run_id) await q("UPDATE automation_runs SET outcome = 'held', skip_reason = $2 WHERE id = $1", [p.run_id, reason]);
    await notify(p.business_id, "held", `A video was held instead of posted: ${reason}`, `/projects/${p.id}`);
    await audit("publish", "video.held", "final_video", fvId, { reason });
    return { queued: false, checks };
  }
  const conn = (await liveConnection(p.business_id))!;
  await q("UPDATE final_videos SET publish_state = 'approved', held_reason = NULL, approved_by = $2, approved_at = now() WHERE id = $1", [fvId, human.by]);
  await q(
    `INSERT INTO publish_jobs (id, final_video_id, connection_id, caption, hashtags, idempotency_key)
     VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (idempotency_key) DO UPDATE SET status = CASE WHEN publish_jobs.status IN ('held','failed') AND publish_jobs.platform_post_id IS NULL THEN 'queued' ELSE publish_jobs.status END,
       next_attempt_at = now(), connection_id = EXCLUDED.connection_id, caption = EXCLUDED.caption, hashtags = EXCLUDED.hashtags`,
    [newId("pub_"), fvId, conn.id, fv.caption, json(fv.hashtags), `publish:${fvId}`],
  );
  await audit(human.by, "publish.queued", "final_video", fvId, { mode });
  return { queued: true, checks };
}

interface PublishJob {
  id: string;
  final_video_id: string;
  connection_id: string;
  caption: string;
  hashtags: string[];
  is_ai_generated: boolean;
  status: string;
  container_id: string | null;
  container_created_at: Date | null;
  public_link_token: string | null;
  platform_post_id: string | null;
  attempt_number: number;
}

// Real Instagram needs time to process an upload; the demo stand-in is instant.
const pollSeconds = () => Number(process.env.PUBLISH_POLL_SECONDS ?? (config.socialMode === "mock" ? 0 : 60));
const MAX_ATTEMPTS = 3;

async function retryOrFail(job: PublishJob, error: string, p: Project) {
  await revokePublicLink(job.public_link_token);
  const attempts = job.attempt_number;
  if (attempts >= MAX_ATTEMPTS) {
    await q("UPDATE publish_jobs SET status = 'failed', error = $2, container_id = NULL, public_link_token = NULL WHERE id = $1", [job.id, error.slice(0, 500)]);
    await notify(p.business_id, "publish_failed", `Posting to Instagram failed: ${error.slice(0, 200)}`, `/projects/${p.id}`);
    await audit("publish", "publish.failed", "publish_job", job.id, { error });
    return;
  }
  const backoffMin = 2 ** attempts;
  await q(
    "UPDATE publish_jobs SET status = 'queued', error = $2, container_id = NULL, container_created_at = NULL, public_link_token = NULL, next_attempt_at = now() + ($3 || ' minutes')::interval WHERE id = $1",
    [job.id, error.slice(0, 500), String(backoffMin)],
  );
}

/** Two-step container flow with status polling; a retried job can never double-post. */
export async function processPublishJobs(now = new Date()): Promise<number> {
  const jobs = await q<PublishJob>("SELECT * FROM publish_jobs WHERE status IN ('queued','publishing') AND next_attempt_at <= $1 ORDER BY created_at LIMIT 10", [now]);
  const adapter = getPublishAdapter();
  let n = 0;
  for (const job of jobs) {
    const fv = await one<FinalVideo>("SELECT * FROM final_videos WHERE id = $1", [job.final_video_id]);
    const p = await one<Project>("SELECT * FROM projects WHERE id = $1", [fv.project_id]);
    const b = await getBusiness(p.business_id);
    const conn = await maybe<{ id: string; status: string; encrypted_token: string; external_account_id: string }>("SELECT * FROM social_connections WHERE id = $1", [job.connection_id]);
    if (job.platform_post_id) {
      await q("UPDATE publish_jobs SET status = 'published' WHERE id = $1", [job.id]);
      continue;
    }
    // A pause holds anything queued to post (Section 7.8); a lapsed connection holds it too.
    if ((p.origin === "auto" && b.paused) || !conn || conn.status !== "connected") {
      const reason = !conn || conn.status !== "connected" ? "Instagram is disconnected or needs reconnecting" : "Automatic Mode is paused";
      await q("UPDATE publish_jobs SET status = 'held', error = $2 WHERE id = $1", [job.id, reason]);
      await q("UPDATE final_videos SET publish_state = 'awaiting_approval', held_reason = $2 WHERE id = $1", [fv.id, reason]);
      await revokePublicLink(job.public_link_token);
      continue;
    }
    const token = decrypt(conn.encrypted_token);
    try {
      if (!job.container_id) {
        const acct = await adapter.checkAccount(token);
        if (!acct.healthy) {
          await q("UPDATE social_connections SET status = 'needs_reconnect' WHERE id = $1", [conn.id]);
          await q("UPDATE business_profiles SET paused = true WHERE id = $1 AND automatic_mode_setting <> 'off'", [p.business_id]);
          await notify(p.business_id, "reconnect", "Your Instagram connection lapsed. Automatic Mode is paused until you reconnect.", "/marketing");
          continue; // held on the next pass
        }
        const lim = await adapter.publishingLimit(token, conn.external_account_id);
        if (lim.used >= lim.total) {
          await q("UPDATE publish_jobs SET next_attempt_at = now() + interval '1 hour', error = 'publishing limit reached' WHERE id = $1", [job.id]);
          continue;
        }
        const link = await createPublicLink(fv.file_path!, 24 * 3600);
        const caption = `${job.caption}${job.hashtags.length ? `\n\n${job.hashtags.join(" ")}` : ""}`.slice(0, 2200);
        const containerId = await adapter.createContainer({ token, accountId: conn.external_account_id, videoUrl: link.url, caption, isAiGenerated: true });
        await q(
          "UPDATE publish_jobs SET status = 'publishing', container_id = $2, container_created_at = now(), public_link_token = $3, attempt_number = attempt_number + 1, next_attempt_at = now() + ($4 || ' seconds')::interval WHERE id = $1",
          [job.id, containerId, link.token, String(pollSeconds())],
        );
        await audit("publish", "publish.container_created", "publish_job", job.id, { containerId, is_ai_generated: true });
        n++;
        continue;
      }
      const st = await adapter.containerStatus(token, job.container_id);
      if (st.status === "FINISHED") {
        // Claim the publish step so a concurrent tick cannot publish twice.
        const claim = await q("UPDATE publish_jobs SET next_attempt_at = now() + interval '10 minutes' WHERE id = $1 AND platform_post_id IS NULL AND next_attempt_at <= $2 RETURNING id", [job.id, now]);
        if (!claim.length) continue;
        const mediaId = await adapter.publish(token, conn.external_account_id, job.container_id);
        await q("UPDATE publish_jobs SET platform_post_id = $2 WHERE id = $1", [job.id, mediaId]);
        const permalink = await adapter.permalink(token, mediaId);
        await q("UPDATE publish_jobs SET status = 'published', permalink = $2, published_at = now(), error = NULL WHERE id = $1", [job.id, permalink]);
        await revokePublicLink(job.public_link_token);
        await q("UPDATE final_videos SET publish_state = 'posted', held_reason = NULL WHERE id = $1", [fv.id]);
        const cost = (await projectCosts([p.id])).get(p.id)!;
        if (p.run_id) await q("UPDATE automation_runs SET outcome = 'posted', finished_at = now(), status = 'done' WHERE id = $1", [p.run_id]);
        await notify(p.business_id, "posted", `Posted to Instagram${permalink ? `: ${permalink}` : ""}. API cost: ${fmtUsd(cost.total)}. Rate the video in your suite.`, permalink ?? `/projects/${p.id}`);
        await audit("publish", "publish.published", "publish_job", job.id, { mediaId, permalink, is_ai_generated: true });
        n++;
      } else if (st.status === "IN_PROGRESS") {
        const age = now.getTime() - new Date(job.container_created_at!).getTime();
        if (age > 5 * 60_000) await retryOrFail(job, "container did not finish within 5 minutes", p);
        else await q("UPDATE publish_jobs SET next_attempt_at = now() + ($2 || ' seconds')::interval WHERE id = $1", [job.id, String(pollSeconds())]);
      } else if (st.status === "PUBLISHED") {
        await q("UPDATE publish_jobs SET status = 'published', published_at = COALESCE(published_at, now()) WHERE id = $1", [job.id]);
        await q("UPDATE final_videos SET publish_state = 'posted' WHERE id = $1", [fv.id]);
      } else {
        await retryOrFail(job, `container ${st.status}${st.detail ? `: ${st.detail}` : ""}`, p);
      }
    } catch (e) {
      await retryOrFail(job, String(e), p);
    }
  }
  return n;
}

/** On resume or reconnect, held posts go back to the queue (their checks run again at processing time). */
export async function requeueHeld(businessId: string): Promise<void> {
  const held = await q<{ id: string; final_video_id: string }>(
    `SELECT pj.id, pj.final_video_id FROM publish_jobs pj JOIN final_videos f ON f.id = pj.final_video_id JOIN projects p ON p.id = f.project_id
     WHERE p.business_id = $1 AND pj.status = 'held'`,
    [businessId],
  );
  for (const h of held) {
    await q("UPDATE publish_jobs SET status = 'queued', next_attempt_at = now(), error = NULL WHERE id = $1", [h.id]);
    await q("UPDATE final_videos SET publish_state = 'approved', held_reason = NULL WHERE id = $1", [h.final_video_id]);
  }
}
