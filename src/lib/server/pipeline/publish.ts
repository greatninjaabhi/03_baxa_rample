// Final checks and the publish queue (PRD Sections 7.6, 8.2; FR-31.22, FR-31.27 to FR-31.31).
import { allPassed, HELD_OFF_REASON, postingDecision, type NamedCheck } from "../../core/automation-rules";
import { captionRuleFailures, normalizeCaptionPrefs } from "../../core/caption-prefs";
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

/** Posts are counted in a rolling week less 6 hours, so weekly slots a few minutes apart never block each other. */
export const WEEK_WINDOW_MS = 7 * 86_400_000 - 6 * 3_600_000;

interface RunRow {
  id: string;
  setting: "review_first" | "auto_post";
  outcome: string | null;
  target_post_at: Date | null;
}

export async function runFinalChecks(fvId: string, mode: PublishMode, human: { passed: boolean; detail: string }, now = new Date()): Promise<NamedCheck[]> {
  const fv = await one<FinalVideo>("SELECT * FROM final_videos WHERE id = $1", [fvId]);
  const p = await one<Project>("SELECT * FROM projects WHERE id = $1", [fv.project_id]);
  const b = await getBusiness(p.business_id);
  const scenes = await getScenes(fv.storyboard_version_id);
  const checks: NamedCheck[] = [];
  checks.push({ name: "human", ...human });
  const run = p.run_id ? await maybe<RunRow>("SELECT id, setting, outcome, target_post_at FROM automation_runs WHERE id = $1", [p.run_id]) : null;
  if (p.origin === "auto" && run && mode !== "manual") {
    // AM4-1: the owner's current setting, compared with the setting the run was created under.
    const decision = postingDecision(run.setting, b.automatic_mode_setting, b.paused);
    const ok = decision === "off" ? false : mode === "auto_post" ? decision === "auto_post" : true;
    const detail =
      decision === "off" ? HELD_OFF_REASON
      : decision === "review_first" && mode === "auto_post" ? "Automatic Mode is on Review first now, so the owner must approve this video"
      : `setting ${b.automatic_mode_setting.replace(/_/g, " ")} (run created under ${run.setting.replace(/_/g, " ")})`;
    checks.push({ name: "automatic_mode", passed: ok, detail });
    if (mode === "auto_post") {
      // AM4-2: without a person, the run's policy approval must still be valid.
      const v = await one<{ policy_approval_id: string | null }>("SELECT policy_approval_id FROM storyboard_versions WHERE id = $1", [fv.storyboard_version_id]);
      const { policyStatus } = await import("./automation");
      const pol = await policyStatus(v.policy_approval_id, now);
      checks.push({ name: "policy", passed: pol.valid, detail: pol.reason });
      // AM4-8: Auto-post needs a passing visual check; borderline, failed or errored checks go to the owner.
      const qa = fv.qa_verdict;
      checks.push({ name: "visual_qa", passed: qa === "pass", detail: qa === "pass" ? "the visual check passed" : `the visual check did not pass (${qa ?? "not run"}${fv.qa_detail ? `: ${fv.qa_detail}` : ""})` });
    }
  }
  // AM4-6: a video never ships without its voiceover unless the owner chose that.
  const { elevenLabsConfigured } = await import("../voice/elevenlabs");
  const vs = fv.voice_status;
  const voiceOk =
    vs === null || vs === "ok" || vs === "none" ? true
    : vs === "builtin" ? mode !== "auto_post" || !elevenLabsConfigured()
    : Boolean(fv.voice_confirmed_by) && mode !== "auto_post";
  checks.push({
    name: "voice",
    passed: voiceOk,
    detail: vs === "failed" ? (fv.voice_confirmed_by ? "posting without a voiceover, confirmed by the owner" : "voiceover could not be generated") : vs === "builtin" && !voiceOk ? "the backup voice was used instead of the chosen voice" : `voice ${vs ?? "not recorded"}`,
  });
  checks.push({
    name: "technical",
    passed: fv.technical_check_status === "passed" || fv.technical_check_status === "person_approved",
    detail: `technical check ${fv.technical_check_status}`,
  });
  // Facts are re-checked against promotions valid at post time.
  const sources = await factSourcesFor(p.business_id, p.origin === "auto" ? { today: now.toISOString().slice(0, 10), calendarDate: run?.target_post_at ? new Date(run.target_post_at).toISOString().slice(0, 10) : null } : { ownerPrompt: p.original_prompt, clarifyingAnswer: p.clarifying_answer, today: now.toISOString().slice(0, 10) });
  const videoFacts = validateFacts(scenes.flatMap((s) => [{ field: `scene ${s.scene_order} voiceover`, text: s.voiceover }, { field: `scene ${s.scene_order} on-screen text`, text: s.on_screen_text }]), sources);
  checks.push({ name: "fact_validator", passed: videoFacts.ok, detail: videoFacts.ok ? "every fact has a current source" : describeUnsupported(videoFacts.unsupported) });
  const capFacts = validateFacts([{ field: "caption", text: fv.caption }, { field: "hashtags", text: fv.hashtags.join(" ") }], sources);
  // AM4-12: the caption check also covers the 2,200 character limit and the banned list, and says which rule failed.
  const capRules = captionRuleFailures(fv.caption, fv.hashtags, normalizeCaptionPrefs(b.caption_prefs));
  const capProblems = [...(capFacts.ok ? [] : [`facts: ${describeUnsupported(capFacts.unsupported)}`]), ...capRules];
  checks.push({ name: "caption", passed: capProblems.length === 0, detail: capProblems.length ? capProblems.join("; ") : "caption facts have a current source; length and banned words OK" });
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
    const weekAgo = new Date(now.getTime() - WEEK_WINDOW_MS);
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
 * AM4-1 Off: never post. The video stays viewable (Download and Post to
 * Instagram still work), publish_state = 'held', and the run is cancelled.
 */
export async function holdBecauseOff(fvId: string, projectId: string, runId: string | null, now = new Date()): Promise<void> {
  await q("UPDATE final_videos SET publish_state = 'held', held_reason = $2, expires_at = COALESCE(expires_at, $3) WHERE id = $1", [fvId, HELD_OFF_REASON, new Date(now.getTime() + 7 * 86_400_000)]);
  await q("UPDATE publish_jobs SET status = 'held', error = $2 WHERE final_video_id = $1 AND status = 'queued' AND platform_post_id IS NULL", [fvId, HELD_OFF_REASON]);
  if (runId) await q("UPDATE automation_runs SET status = 'done', outcome = 'cancelled', finished_at = COALESCE(finished_at, $2) WHERE id = $1", [runId, now]);
  await audit("publish", "video.held_off", "final_video", fvId, { project: projectId });
}

/** Holds a video for the owner's thumbs up (Review first) with the reason shown on the project page. */
export async function holdForOwner(fvId: string, reason: string, now = new Date()): Promise<void> {
  const fv = await one<FinalVideo>("SELECT * FROM final_videos WHERE id = $1", [fvId]);
  const p = await one<Project>("SELECT * FROM projects WHERE id = $1", [fv.project_id]);
  await q("UPDATE final_videos SET publish_state = 'awaiting_approval', held_reason = $2, expires_at = COALESCE(expires_at, $3) WHERE id = $1", [fvId, reason, new Date(now.getTime() + 7 * 86_400_000)]);
  await q("UPDATE publish_jobs SET status = 'held', error = $2 WHERE final_video_id = $1 AND status = 'queued' AND platform_post_id IS NULL", [fvId, reason.slice(0, 500)]);
  if (p.run_id) await q("UPDATE automation_runs SET outcome = 'awaiting_approval', skip_reason = $2 WHERE id = $1", [p.run_id, reason.slice(0, 1000)]);
  await notify(p.business_id, "awaiting_approval", `A new automatic video is waiting for your approval: ${reason}`, `/projects/${p.id}`);
  await audit("publish", "video.held_for_owner", "final_video", fvId, { reason });
}

/**
 * Queues a post if every check passes; otherwise holds the video (as "held"
 * when Automatic Mode is off, else as "Awaiting approval") with the reason
 * logged and the owner notified. postAt schedules the post at its slot (AM4-7).
 */
export async function approveForPosting(
  fvId: string,
  mode: PublishMode,
  human: { passed: boolean; detail: string; by: string },
  opts: { postAt?: Date | null; now?: Date } = {},
): Promise<{ queued: boolean; checks: NamedCheck[] }> {
  const now = opts.now ?? new Date();
  const fv = await one<FinalVideo>("SELECT * FROM final_videos WHERE id = $1", [fvId]);
  const p = await one<Project>("SELECT * FROM projects WHERE id = $1", [fv.project_id]);
  const checks = await runFinalChecks(fvId, mode, human, now);
  if (!allPassed(checks)) {
    const failed = checks.filter((c) => !c.passed);
    const reason = failed.map((c) => `${c.name.replace(/_/g, " ")}: ${c.detail}`).join("; ");
    if (failed.some((c) => c.name === "automatic_mode" && c.detail === HELD_OFF_REASON)) {
      await holdBecauseOff(fvId, p.id, p.run_id, now);
      return { queued: false, checks };
    }
    await q("UPDATE final_videos SET publish_state = 'awaiting_approval', held_reason = $2, expires_at = COALESCE(expires_at, $3) WHERE id = $1", [fvId, reason, new Date(now.getTime() + 7 * 86_400_000)]);
    if (p.run_id) await q("UPDATE automation_runs SET outcome = 'held', skip_reason = $2 WHERE id = $1", [p.run_id, reason]);
    await notify(p.business_id, "held", `A video was held instead of posted: ${reason}`, `/projects/${p.id}`);
    await audit("publish", "video.held", "final_video", fvId, { reason });
    return { queued: false, checks };
  }
  const conn = (await liveConnection(p.business_id))!;
  const postAt = opts.postAt && opts.postAt > now ? opts.postAt : now;
  await q("UPDATE final_videos SET publish_state = 'approved', held_reason = NULL, approved_by = $2, approved_at = $3 WHERE id = $1", [fvId, human.by, now]);
  await q(
    `INSERT INTO publish_jobs (id, final_video_id, connection_id, caption, hashtags, idempotency_key, next_attempt_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (idempotency_key) DO UPDATE SET status = CASE WHEN publish_jobs.status IN ('held','failed') AND publish_jobs.platform_post_id IS NULL THEN 'queued' ELSE publish_jobs.status END,
       next_attempt_at = EXCLUDED.next_attempt_at, connection_id = EXCLUDED.connection_id, caption = EXCLUDED.caption, hashtags = EXCLUDED.hashtags`,
    [newId("pub_"), fvId, conn.id, fv.caption, json(fv.hashtags), `publish:${fvId}`, postAt],
  );
  await audit(human.by, "publish.queued", "final_video", fvId, { mode, post_at: postAt.toISOString() });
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
    // AM4-1 / AM4-2: honored up to the moment of posting. An automatic post queued without a person
    // re-checks the owner's current setting and the policy approval before the container is created.
    if (p.origin === "auto" && !job.container_id && fv.approved_by === "auto-post" && p.run_id) {
      const run = await maybe<RunRow>("SELECT id, setting, outcome, target_post_at FROM automation_runs WHERE id = $1", [p.run_id]);
      const decision = run ? postingDecision(run.setting, b.automatic_mode_setting, b.paused) : "off";
      if (decision === "off") {
        await holdBecauseOff(fv.id, p.id, p.run_id, now);
        continue;
      }
      if (decision === "review_first") {
        await holdForOwner(fv.id, "Automatic Mode was switched to Review first: give it a thumbs up to post", now);
        continue;
      }
      const v = await one<{ policy_approval_id: string | null }>("SELECT policy_approval_id FROM storyboard_versions WHERE id = $1", [fv.storyboard_version_id]);
      const { policyStatus } = await import("./automation");
      const pol = await policyStatus(v.policy_approval_id, now);
      if (!pol.valid) {
        await holdForOwner(fv.id, `${pol.reason[0].toUpperCase()}${pol.reason.slice(1)}. Approve it yourself to post`, now);
        continue;
      }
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
        // Claim container creation so overlapping ticks never upload the same video twice.
        const claimed = await q("UPDATE publish_jobs SET next_attempt_at = $2::timestamptz + interval '3 minutes' WHERE id = $1 AND container_id IS NULL AND next_attempt_at <= $2 RETURNING id", [job.id, now]);
        if (!claimed.length) continue;
        const link = await createPublicLink(fv.file_path!, 24 * 3600);
        const caption = `${job.caption}${job.hashtags.length ? `\n\n${job.hashtags.join(" ")}` : ""}`.slice(0, 2200);
        const containerId = await adapter.createContainer({ token, accountId: conn.external_account_id, videoUrl: link.url, caption, isAiGenerated: true });
        await q(
          "UPDATE publish_jobs SET status = 'publishing', container_id = $2, container_created_at = $5, public_link_token = $3, attempt_number = attempt_number + 1, next_attempt_at = $5::timestamptz + ($4 || ' seconds')::interval WHERE id = $1",
          [job.id, containerId, link.token, String(pollSeconds()), now],
        );
        await audit("publish", "publish.container_created", "publish_job", job.id, { containerId, is_ai_generated: true });
        n++;
        continue;
      }
      const st = await adapter.containerStatus(token, job.container_id);
      if (st.status === "FINISHED") {
        // Claim the publish step so a concurrent tick cannot publish twice.
        const claim = await q("UPDATE publish_jobs SET next_attempt_at = $2::timestamptz + interval '10 minutes' WHERE id = $1 AND platform_post_id IS NULL AND next_attempt_at <= $2 RETURNING id", [job.id, now]);
        if (!claim.length) continue;
        const mediaId = await adapter.publish(token, conn.external_account_id, job.container_id);
        await q("UPDATE publish_jobs SET platform_post_id = $2 WHERE id = $1", [job.id, mediaId]);
        const permalink = await adapter.permalink(token, mediaId);
        await q("UPDATE publish_jobs SET status = 'published', permalink = $2, published_at = $3, error = NULL WHERE id = $1", [job.id, permalink, now]);
        await revokePublicLink(job.public_link_token);
        await q("UPDATE final_videos SET publish_state = 'posted', held_reason = NULL WHERE id = $1", [fv.id]);
        const cost = (await projectCosts([p.id])).get(p.id)!;
        if (p.run_id) await q("UPDATE automation_runs SET outcome = 'posted', finished_at = $2, status = 'done' WHERE id = $1", [p.run_id, now]);
        await notify(p.business_id, "posted", `Posted to Instagram${permalink ? `: ${permalink}` : ""}. API cost: ${fmtUsd(cost.total)}. Rate the video in your suite.`, permalink ?? `/projects/${p.id}`);
        await audit("publish", "publish.published", "publish_job", job.id, { mediaId, permalink, is_ai_generated: true });
        n++;
      } else if (st.status === "IN_PROGRESS") {
        const age = now.getTime() - new Date(job.container_created_at!).getTime();
        if (age > 5 * 60_000) await retryOrFail(job, "container did not finish within 5 minutes", p);
        else await q("UPDATE publish_jobs SET next_attempt_at = $3::timestamptz + ($2 || ' seconds')::interval WHERE id = $1", [job.id, String(pollSeconds()), now]);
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
     WHERE p.business_id = $1 AND pj.status = 'held' AND f.publish_state <> 'held' AND COALESCE(pj.error, '') NOT LIKE 'Automatic Mode was switched%'`,
    [businessId],
  );
  for (const h of held) {
    await q("UPDATE publish_jobs SET status = 'queued', next_attempt_at = now(), error = NULL WHERE id = $1", [h.id]);
    await q("UPDATE final_videos SET publish_state = 'approved', held_reason = NULL WHERE id = $1", [h.final_video_id]);
  }
}
