"use server";
// Server actions: thin wrappers that authenticate, call the pipeline, and redirect.
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { login } from "@/lib/server/accounts";
import { AiError } from "@/lib/server/ai";
import { requireUser, requireSignedIn, setSessionCookie } from "@/lib/server/auth";
import { audit } from "@/lib/server/audit";
import { clear as clearLimit, clientIp, enforce, limitCostly, LIMITS_PER_WINDOW } from "@/lib/server/rate-limit";
import { json, newId, NotFoundError, q, UserError } from "@/lib/server/db";
import { driveAndChain, driveNeeded, FUNCTION_BUDGET_MS } from "@/lib/server/drive";
import { tick } from "@/lib/server/jobs";
import { deleteAsset, deleteAssets, setAssetsDisabled, tagAsset, updateAssetTags, uploadPhoto } from "@/lib/server/pipeline/assets";
import { recordExport } from "@/lib/server/pipeline/assemble";
import { endSteer, pickConcept, setSteer, suggestIdeas, ConceptFailure } from "@/lib/server/pipeline/concepts";
import { editCaption, submitFeedback, videoForOwner } from "@/lib/server/pipeline/feedback";
import { deleteProject } from "@/lib/server/pipeline/projects";
import * as editor from "@/lib/server/pipeline/editor";
import { prepareProject } from "@/lib/server/pipeline/prepare";
import { approveForPosting } from "@/lib/server/pipeline/publish";
import * as registry from "@/lib/server/pipeline/registry";
import * as review from "@/lib/server/pipeline/review";
import { disconnect } from "@/lib/server/pipeline/social";
import * as sb from "@/lib/server/pipeline/storyboard";
import * as auto from "@/lib/server/pipeline/automation";
import { putFile, signedUrl } from "@/lib/server/storage";
import { LIMITS, WEEKDAYS } from "@/lib/core/vocab";
import { describeUnsupported, validateFacts } from "@/lib/core/facts";
import { normalizeCaptionStyle, PRESETS, type CaptionStyle } from "@/lib/core/caption-style";
import { normalizeCaptionPrefs } from "@/lib/core/caption-prefs";
import { ASAP, SLOT_WEEKDAYS, type PostSlot } from "@/lib/core/schedule";
import { factSourcesFor, getBusiness, liveConnection } from "@/lib/server/repo";
import { normalizeVoice, normalizeVideoVoice, VETTED_VOICES, VOICE_STYLE_STABILITY, type VoiceStyle } from "@/lib/server/voice/settings";
import { isValidEmail } from "@/lib/server/email";
import { safeLocalPath } from "@/lib/core/safe-path";
import { confirmNoVoice, retryVoiceover } from "@/lib/server/pipeline/assemble";
import * as cal from "@/lib/server/pipeline/calendar";
import * as music from "@/lib/server/music";
import { MOODS, VOLUMES, normalizeVideoMusic, type Mood, type MusicSettings } from "@/lib/core/music";

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const b = (f: FormData, k: string) => f.get(k) === "on" || f.get(k) === "true";

function withParam(path: string, key: string, value: string): string {
  const [base, hash] = path.split("#");
  const sep = base.includes("?") ? "&" : "?";
  return `${base}${sep}${key}=${encodeURIComponent(value.slice(0, 600))}${hash ? `#${hash}` : ""}`;
}

function messageOf(e: unknown): string {
  if (e instanceof sb.ValidationFailure) return `The storyboard did not pass validation: ${e.errors.join(" ")}`;
  if (e instanceof UserError || e instanceof AiError || e instanceof ConceptFailure || e instanceof NotFoundError) return e.message;
  // Unexpected errors can carry internal details (SQL, file paths, provider responses): log them, show a plain message.
  console.error(e);
  return "Something went wrong. Please try again.";
}

/** Runs fn; on error redirects back with the message, otherwise to fn's target (or back). */
async function act(back: string, fn: () => Promise<string | void>): Promise<never> {
  let target: string;
  try {
    target = (await fn()) ?? back;
  } catch (e) {
    target = withParam(back, "error", messageOf(e));
  }
  revalidatePath("/", "layout");
  redirect(safeLocalPath(target));
}

// ------------------------------------------------------------- accounts

export async function loginAction(f: FormData) {
  await act("/login", async () => {
    const ip = await clientIp();
    await enforce(`login:ip:${ip}`, LIMITS_PER_WINDOW.loginPerIp, "sign-in attempts");
    await enforce("login:account", LIMITS_PER_WINDOW.loginPerAccount, "sign-in attempts");
    const token = await login(s(f, "email"), String(f.get("password") ?? ""));
    await clearLimit(`login:ip:${ip}`);
    await setSessionCookie(token);
    return "/";
  });
}

// ------------------------------------------------------------- profile

export async function saveProfileAction(f: FormData) {
  const { user, businessId } = await requireUser();
  await act("/profile", async () => {
    const prices = f.getAll("service_price").map((x) => String(x).trim());
    const services = f.getAll("service_name")
      .map((n, i) => ({ name: String(n).trim(), price: prices[i] ?? "" }))
      .filter((x) => x.name)
      .map((x) => ({ name: x.name.slice(0, 80), price: x.price.replace(/^\$/, "").slice(0, 20) }));
    const colors = s(f, "brand_colors").split(/[\s,]+/).filter((c) => /^#?[0-9a-f]{3,8}$/i.test(c)).slice(0, 5);
    const link = s(f, "booking_link");
    if (link && !/^https?:\/\//i.test(link)) throw new UserError("The booking link must start with http:// or https://");
    const phone = s(f, "phone").slice(0, 40);
    if (phone && !/^[0-9+().\-\s]{7,}$/.test(phone)) throw new UserError("Enter the phone number with digits only (spaces, dashes and brackets are fine).");
    await q(
      `UPDATE business_profiles SET name=$2, business_type=$3, audience=$4, extra_facts=$5, services=$6, brand_colors=$7, tone=$8, address=$9, booking_link=$10,
         hours=$11, phone=$12, updated_at=now() WHERE id=$1`,
      [businessId, s(f, "name").slice(0, 120), s(f, "business_type").slice(0, 80), s(f, "audience").slice(0, 300), s(f, "extra_facts").slice(0, 2000), json(services), json(colors), s(f, "tone").slice(0, 120), s(f, "address").slice(0, 300), link.slice(0, 300), s(f, "hours").slice(0, 200), phone],
    );
    // AM4-14: an owner call to action is checked by the fact validator like any other owner text.
    const cta = s(f, "cta_text").slice(0, 90);
    if (cta) {
      await q("UPDATE business_profiles SET cta_text = '' WHERE id = $1", [businessId]);
      const r = validateFacts([{ field: "call to action", text: cta }], await factSourcesFor(businessId));
      if (!r.ok) throw new UserError(`${describeUnsupported(r.unsupported)}. Add it to your profile or an active promotion first.`);
    }
    await q("UPDATE business_profiles SET cta_text = $2 WHERE id = $1", [businessId, cta]);
    const logo = f.get("logo");
    if (logo instanceof File && logo.size > 0) {
      if (!/^image\/(png|jpeg|webp)$/.test(logo.type)) throw new UserError("Upload the logo as PNG, JPEG, or WebP.");
      const path = await putFile(`businesses/${businessId}/logo-${Date.now()}.${logo.type.split("/")[1].replace("jpeg", "jpg")}`, Buffer.from(await logo.arrayBuffer()));
      await q("UPDATE business_profiles SET logo_path = $2 WHERE id = $1", [businessId, path]);
    }
    await audit(user.id, "profile.updated", "business", businessId);
    return withParam("/profile", "ok", "Profile saved.");
  });
}

export async function addPromotionAction(f: FormData) {
  const { user, businessId } = await requireUser();
  await act("/profile#promotions", async () => {
    const offer = s(f, "offer_text");
    if (!offer) throw new UserError("Describe the offer.");
    const start = s(f, "start_date") || new Date().toISOString().slice(0, 10);
    const end = s(f, "end_date") || null;
    if (end && end < start) throw new UserError("The end date must be on or after the start date.");
    const days = WEEKDAYS.filter((d) => b(f, `day_${d}`));
    const id = newId("promo_");
    await q("INSERT INTO promotions (id, business_id, offer_text, price, valid_days, start_date, end_date) VALUES ($1,$2,$3,$4,$5,$6,$7)", [
      id, businessId, offer.slice(0, 200), s(f, "price").replace(/^\$/, "").slice(0, 20), json(days), start, end,
    ]);
    await audit(user.id, "promotion.added", "promotion", id);
    return withParam("/profile#promotions", "ok", "Promotion added.");
  });
}

export async function endPromotionAction(f: FormData) {
  const { user, businessId } = await requireUser();
  await act("/profile#promotions", async () => {
    await q("UPDATE promotions SET status = 'ended' WHERE id = $1 AND business_id = $2", [s(f, "id"), businessId]);
    await audit(user.id, "promotion.ended", "promotion", s(f, "id"));
  });
}

export async function uploadOnePhotoAction(f: FormData): Promise<{ ok: boolean; message: string }> {
  const { user, businessId } = await requireUser();
  const file = f.get("photo");
  const name = String(f.get("name") ?? (file instanceof File ? file.name : "photo"));
  try {
    if (!(file instanceof File) || file.size === 0) throw new UserError("Choose a photo.");
    if (!b(f, "rights")) throw new UserError("Confirm you have the right to use these photos.");
    // Each photo is tagged by Claude, so uploads have their own (larger) hourly limit.
    await enforce(`photos:${user.id}`, LIMITS_PER_WINDOW.photos, "photo uploads in the last hour");
    await uploadPhoto({ businessId, actor: user.id, filename: name, data: Buffer.from(await file.arrayBuffer()), rightsConfirmed: true, customerFace: b(f, "customer_face"), consent: b(f, "consent") });
    return { ok: true, message: name };
  } catch (e) {
    return { ok: false, message: `${name}: ${messageOf(e)}` };
  }
}

export async function finishUploadAction(f: FormData) {
  await requireUser();
  const added = Number(f.get("added") ?? 0);
  const failed = f.getAll("failed").map(String);
  revalidatePath("/", "layout");
  if (failed.length) redirect(withParam("/onboarding", "error", `${added} photo(s) added. Some photos were not added. ${failed.join(" ")}`));
  redirect(withParam("/onboarding", "ok", `${added} photo(s) added and tagged.`));
}

export async function updateAssetAction(f: FormData) {
  const { user, businessId } = await requireUser();
  await act("/onboarding", async () => {
    await updateAssetTags(businessId, s(f, "id"), user.id, { area: s(f, "area") || undefined, customerFace: b(f, "customer_face"), consent: b(f, "consent") });
  });
}

export async function retagAssetAction(f: FormData) {
  const { businessId } = await requireUser();
  await act("/onboarding", async () => {
    const rows = await q("SELECT 1 FROM assets WHERE id = $1 AND business_id = $2", [s(f, "id"), businessId]);
    if (!rows.length) throw new UserError("Photo not found.");
    await tagAsset(s(f, "id"));
  });
}

/** Mass select in the photo library: disable, enable or delete the selected photos. */
export async function bulkAssetsAction(f: FormData) {
  const { user, businessId } = await requireUser();
  await act("/onboarding", async () => {
    const ids = f.getAll("ids").map(String);
    const op = s(f, "op");
    const n = (k: number) => `${k} photo${k === 1 ? "" : "s"}`;
    if (op === "disable" || op === "enable") {
      const r = await setAssetsDisabled(businessId, ids, user.id, op === "disable");
      return withParam("/onboarding", "ok", `${n(r.done)} ${op === "disable" ? "disabled. They will not be used in new videos" : "enabled"}.`);
    }
    if (op === "delete") {
      const r = await deleteAssets(businessId, ids, user.id);
      if (r.skipped.length) return withParam("/onboarding", "warn", `${n(r.done)} deleted. ${n(r.skipped.length)} kept because they are in a video that is rendering or in review; try again when it finishes.`);
      return withParam("/onboarding", "ok", `${n(r.done)} deleted.`);
    }
    throw new UserError("Choose Disable, Enable or Delete.");
  });
}

export async function deleteAssetAction(f: FormData) {
  const { user, businessId } = await requireUser();
  await act("/onboarding", async () => deleteAsset(businessId, s(f, "id"), user.id));
}

// ------------------------------------------------------------- Manual Mode

/** Runs prepareProject after the response, then keeps an approved video's render moving. */
async function prepareInBackground(projectId: string, businessId: string, actor: string, started: number): Promise<void> {
  try {
    const outcome = await prepareProject(projectId, businessId, actor, messageOf);
    if (outcome === "approved" && driveNeeded()) await driveAndChain(projectId, 0, started + FUNCTION_BUDGET_MS);
  } catch (e) {
    console.error("[prepare]", projectId, e);
  }
}

/**
 * The Create page (Figma "1 · Create"). "Edit manually instead" opens the project in
 * Manual mode, exactly like Start. "Create & post automatically" needs the heads-up
 * acknowledged, then drafts the storyboard, approves it and posts when the video is ready.
 * Both answer at once and do the Claude work in the background (prepareInBackground):
 * Next.js runs one server action at a time, so a long action would block every tab.
 */
export async function createVideoAction(f: FormData) {
  const started = Date.now();
  const { user, businessId } = await requireUser();
  // "plan": show me the plan first (nothing is made until I approve). "watch": make it, then
  // wait for me to post it. "post" (or the old "auto"): make it and post it by itself.
  const raw = s(f, "mode");
  const mode = raw === "auto" ? "post" : raw === "watch" || raw === "post" ? raw : "plan";
  await act("/create", async () => {
    await limitCostly(user.id);
    const p = await sb.createManualProject({ businessId, actor: user.id, prompt: s(f, "prompt"), deferBrief: true });
    const title = s(f, "title").slice(0, 80);
    if (title) await q("UPDATE projects SET title = $2, updated_at = now() WHERE id = $1", [p.id, title]);
    if (mode !== "plan") {
      await q("UPDATE projects SET autopilot = true, autopilot_post = $2 WHERE id = $1", [p.id, mode === "post"]);
      await audit(user.id, mode === "post" ? "autopilot.acknowledged" : "autopilot.watch_first", "project", p.id);
    }
    after(() => prepareInBackground(p.id, businessId, user.id, started));
    return `/projects/${p.id}`;
  });
}

/** Re-runs the background preparation after it failed or stalled. */
export async function retryPrepareAction(f: FormData) {
  const started = Date.now();
  const { user, businessId } = await requireUser();
  const id = s(f, "project_id");
  await act(`/projects/${id}`, async () => {
    await limitCostly(user.id);
    const p = await sb.getProject(id);
    if (p.business_id !== businessId) throw new NotFoundError("Project not found.");
    await q("UPDATE projects SET failure_reason = NULL, updated_at = now() WHERE id = $1", [id]);
    after(() => prepareInBackground(id, businessId, user.id, started));
  });
}

/** After an automatic attempt failed: stop trying and continue in Manual mode. */
export async function continueManuallyAction(f: FormData) {
  const { user, businessId } = await requireUser();
  const id = s(f, "project_id");
  await act(`/projects/${id}`, async () => {
    const r = await q("UPDATE projects SET autopilot = false, failure_reason = NULL, updated_at = now() WHERE id = $1 AND business_id = $2 RETURNING id", [id, businessId]);
    if (!r.length) throw new NotFoundError("Project not found.");
    await audit(user.id, "autopilot.cancelled", "project", id);
  });
}

export async function suggestIdeasAction() {
  const { user, businessId } = await requireUser();
  await act("/create#ideas", async () => {
    await limitCostly(user.id);
    await suggestIdeas(businessId, user.id);
  });
}

export async function pickIdeaAction(f: FormData) {
  const { user, businessId } = await requireUser();
  await act("/create#ideas", async () => {
    await limitCostly(user.id);
    return `/projects/${(await pickConcept(s(f, "concept_id"), businessId, user.id)).id}`;
  });
}

export async function answerQuestionAction(f: FormData) {
  const { user, businessId } = await requireUser();
  const id = s(f, "project_id");
  await act(`/projects/${id}`, async () => {
    await limitCostly(user.id);
    await sb.answerClarifying(id, businessId, user.id, s(f, "answer"));
  });
}

export async function editBriefAction(f: FormData) {
  const { user, businessId } = await requireUser();
  const id = s(f, "project_id");
  await act(`/projects/${id}`, async () => {
    await sb.editBrief(id, businessId, user.id, {
      goal: s(f, "goal"),
      offer: s(f, "offer") || null,
      audience: s(f, "audience"),
      tone: s(f, "tone"),
      platform: "instagram_reels",
      target_length_s: Math.min(15, Math.max(10, Number(s(f, "target_length_s")) || 12)),
      hook_idea: s(f, "hook_idea"),
      must_include_facts: s(f, "must_include_facts").split("\n").map((x) => x.trim()).filter(Boolean),
      call_to_action: s(f, "call_to_action"),
    });
    return withParam(`/projects/${id}`, "ok", "Brief saved.");
  });
}

export async function generateStoryboardAction(f: FormData) {
  const { user, businessId } = await requireUser();
  const id = s(f, "project_id");
  await act(`/projects/${id}`, async () => {
    await limitCostly(user.id);
    await sb.getProject(id, businessId);
    await sb.generateStoryboard(id, user.id);
  });
}

/** An optional "back" path, kept inside this project's pages (e.g. the Edit shot page). */
function projectBack(f: FormData, id: string): string {
  const back = s(f, "back");
  return back && (back === `/projects/${id}` || back.startsWith(`/projects/${id}/`) || back.startsWith(`/projects/${id}?`)) ? back : `/projects/${id}`;
}

export async function reviseChatAction(f: FormData) {
  const { user, businessId } = await requireUser();
  const id = s(f, "project_id");
  const back = projectBack(f, id);
  await act(back, async () => {
    await limitCostly(user.id);
    // From the Edit shot page the change is scoped to that one shot.
    const scene = Number(s(f, "scene_order"));
    const instruction = s(f, "instruction");
    await sb.reviseByChat(id, businessId, user.id, scene > 0 && instruction ? `In scene ${scene} only: ${instruction}` : instruction);
  });
}

/**
 * "Done editing" on a shot. A rejected edit stays on the shot page with every reason
 * on its own line (the typed values are kept), instead of landing on another page.
 */
export async function reviseInlineAction(f: FormData) {
  const { user, businessId } = await requireUser();
  const id = s(f, "project_id");
  const order = Number(s(f, "scene_order"));
  const shotPage = `/projects/${id}/shots/${order}`;
  await act(shotPage, async () => {
    const edit: sb.InlineEdit = { scene_order: order };
    const vo = f.get("voiceover");
    const ost = f.get("on_screen_text");
    const dur = s(f, "duration_s");
    const bg = s(f, "background_asset_id");
    const tr = s(f, "treatment");
    const mp = f.get("motion_prompt");
    if (mp !== null && String(mp).trim()) edit.motion_prompt = String(mp).trim().slice(0, 600);
    if (vo !== null) edit.voiceover = String(vo);
    if (ost !== null) edit.on_screen_text = String(ost);
    if (dur) edit.duration_s = Number(dur);
    if (bg) edit.background_asset_id = bg;
    if (tr === "animate" || tr === "end_card") edit.treatment = tr;
    if (edit.duration_s !== undefined && !Number.isFinite(edit.duration_s)) throw new UserError(`Shot ${order} was not saved: the duration must be a number of seconds.`);
    try {
      const v = await sb.reviseInline(id, businessId, user.id, [edit]);
      return withParam(`/projects/${id}?view=shots`, "ok", `Shot ${order} saved as version ${v.version}.`);
    } catch (e) {
      if (e instanceof sb.ValidationFailure) throw new UserError(`Shot ${order} was not saved:\n${e.errors.map((x) => `• ${explainEditError(x)}`).join("\n")}`);
      throw e;
    }
  });
}

/** Adds what to do about the storyboard rules owners hit most when editing a shot. */
function explainEditError(error: string): string {
  if (/^The hook lasts/.test(error)) return `${error} The first shot is the hook and must grab attention quickly; set its duration to ${LIMITS.hookMax} seconds or less.`;
  if (/voiceover has \d+ words/.test(error)) return `${error} Shorten the voiceover or make the shot longer.`;
  if (/each scene must be/.test(error)) return `${error} Pick a duration from ${LIMITS.sceneMin} to ${LIMITS.sceneMax} seconds.`;
  if (/^Fact check/.test(error)) return `${error} Only facts from your business profile, promotions or calendar can be stated; add the fact there first or remove it from the text.`;
  return error;
}

/** Keeps a project's render moving in the background right after the request answers (see drive.ts). */
function keepMoving(projectId: string | null | undefined, started: number): void {
  if (projectId && driveNeeded()) after(() => driveAndChain(projectId, 0, started + FUNCTION_BUDGET_MS));
}

export async function approveAction(f: FormData) {
  const started = Date.now();
  const { user, businessId } = await requireUser();
  const id = s(f, "project_id");
  await act(`/projects/${id}`, async () => {
    await limitCostly(user.id);
    await sb.approveVersion(id, businessId, Number(s(f, "version")), user.id);
    // Submit the scenes now and keep the render moving in the background until
    // the video is assembled, instead of waiting for the next scheduled tick.
    keepMoving(id, started);
    return withParam(`/projects/${id}`, "ok", "Approved. Rendering has started; the video will be ready in a few minutes.");
  });
}

export async function deleteProjectAction(f: FormData) {
  const { user, businessId } = await requireUser();
  const id = s(f, "project_id");
  await act(`/projects/${id}`, async () => {
    const r = await deleteProject(id, businessId, user.id);
    return withParam("/drafts", "ok", `Video deleted.${r.notCancellable ? ` ${r.notCancellable} provider job(s) could not be cancelled and will finish.` : ""}`);
  });
}

export async function feedbackAction(f: FormData) {
  const { user, businessId } = await requireUser();
  const back = s(f, "back") || "/drafts";
  await act(back, async () => {
    const thumb = s(f, "thumb") === "down" ? "down" : "up";
    const stars = s(f, "stars") ? Number(s(f, "stars")) : null;
    const r = await submitFeedback({ fvId: s(f, "final_video_id"), businessId, userId: user.id, thumb, reason: s(f, "reason") || null, stars, redo: b(f, "redo") });
    if (r.held) return withParam(back, "warn", `Approved, but held instead of posted: ${r.held}`);
    return withParam(back, "ok", r.posted ? "Approved. The video is queued to post on Instagram." : "Thanks for the feedback.");
  });
}

export async function captionAction(f: FormData) {
  const { user, businessId } = await requireUser();
  const back = s(f, "back") || "/drafts";
  await act(back, async () => {
    await editCaption(s(f, "final_video_id"), businessId, user.id, s(f, "caption"), s(f, "hashtags"));
    return withParam(back, "ok", "Caption saved.");
  });
}

export async function postManualAction(f: FormData) {
  const { user, businessId } = await requireUser();
  const back = s(f, "back") || "/drafts";
  await act(back, async () => {
    const { fv, p } = await videoForOwner(s(f, "final_video_id"), businessId);
    // A video held because Automatic Mode was turned off keeps the manual path (AM4-1).
    if (p.origin === "auto" && fv.publish_state !== "held") throw new UserError("Scheduled videos are approved with a thumbs up.");
    if (fv.publish_state === "posted") throw new UserError("Already posted.");
    if (fv.voice_status === "failed" && !fv.voice_confirmed_by) {
      // AM4-6: posting without a voice needs the owner's confirmation.
      if (!b(f, "confirm_no_voice")) throw new UserError("This video has no voiceover. Retry the voiceover, or tick the box to post it without one.");
      await confirmNoVoice(fv.id, user.id);
    }
    const r = await approveForPosting(fv.id, "manual", { passed: true, detail: "owner posted from the dashboard", by: user.id });
    if (!r.queued) throw new UserError(`Not posted: ${r.checks.filter((c) => !c.passed).map((c) => c.detail).join("; ")}`);
    return withParam(back, "ok", "Queued to post on Instagram.");
  });
}

/** Posting results: put a failed Instagram post back in the queue, on the current connection. */
export async function retryPostAction(f: FormData) {
  const { user, businessId } = await requireUser();
  const back = s(f, "back") || "/drafts";
  await act(back, async () => {
    const { fv } = await videoForOwner(s(f, "final_video_id"), businessId);
    const conn = await liveConnection(businessId);
    if (!conn || conn.status !== "connected") throw new UserError("Reconnect Instagram first, then press Retry.");
    const rows = await q<{ id: string }>(
      "UPDATE publish_jobs SET status = 'queued', attempt_number = 0, error = NULL, next_attempt_at = now(), connection_id = $2 WHERE final_video_id = $1 AND status = 'failed' AND platform_post_id IS NULL RETURNING id",
      [fv.id, conn.id],
    );
    if (!rows.length) throw new UserError("There is no failed post to retry.");
    await audit(user.id, "publish.retried", "final_video", fv.id);
    return withParam(back, "ok", "Posting again. Retrying does not render anything new.");
  });
}

export async function exportAction(f: FormData) {
  const { user, businessId } = await requireUser();
  await act("/drafts", async () => {
    const { fv } = await videoForOwner(s(f, "final_video_id"), businessId);
    if (!fv.file_path) throw new UserError("This video file is not available.");
    await recordExport(fv.id, user.id);
    return `${signedUrl(fv.file_path, 600)}&download=1`;
  });
}

// ------------------------------------------------------------- Automatic Mode

export async function saveAutomationAction(f: FormData) {
  const { user, businessId } = await requireUser();
  await act("/marketing", async () => {
    const setting = s(f, "setting") as "off" | "review_first" | "auto_post";
    const cap = Number(s(f, "weekly_cap") || 1);
    // AM4-7: one posting slot per video per week, in the owner's time zone; or "as soon as ready".
    let slots: PostSlot[] | "asap" | undefined;
    if (b(f, "asap")) slots = ASAP;
    else if (f.has("slot_day_0")) {
      slots = [];
      for (let i = 0; i < cap; i++) {
        const weekday = s(f, `slot_day_${i}`) as PostSlot["weekday"];
        const time = s(f, `slot_time_${i}`) || "11:00";
        if (SLOT_WEEKDAYS.includes(weekday) && /^\d{2}:\d{2}$/.test(time)) slots.push({ weekday, time });
      }
      if (slots.length !== cap) slots = [];
    }
    await auto.updateAutomationSettings(businessId, user.id, {
      setting,
      weeklyCap: cap,
      consentConfirmed: b(f, "consent"),
      timezone: s(f, "timezone") || undefined,
      slots,
      planApprovalRequired: b(f, "plan_approval"),
    });
    return withParam("/marketing", "ok", "Automatic Mode settings saved. Changes apply from the next run.");
  });
}

/** AM4-5: an explicit owner action, available in production, subject to every eligibility rule. */
export async function makeVideoNowAction() {
  const started = Date.now();
  const { user, businessId } = await requireUser();
  await act("/marketing", async () => {
    await limitCostly(user.id);
    const run = await auto.makeVideoNow(businessId, user.id);
    if (run.outcome === "skipped") return withParam("/marketing", "error", `No video was started: ${run.skip_reason ?? "not eligible"}`);
    if (run.outcome === "error") return withParam("/marketing", "error", "Something went wrong while preparing the video. Rample will try again at the next slot.");
    keepMoving(run.project_id, started);
    return withParam("/marketing", "ok", "Your video is being made. It will be ready in a few minutes.");
  });
}

/** AM4-10: the alert email address and the email groups. */
export async function saveAlertsAction(f: FormData) {
  const { user, businessId } = await requireUser();
  await act("/marketing#alerts", async () => {
    const email = s(f, "notify_email");
    if (email && !isValidEmail(email)) throw new UserError("Enter a valid email address.");
    if (email.toLowerCase() === user.email.toLowerCase()) throw new UserError("Use a real inbox; the sign-in address is a placeholder and cannot receive alerts.");
    await q("UPDATE business_profiles SET notify_email = $2, notify_prefs = $3 WHERE id = $1", [businessId, email, json({ approvals: b(f, "pref_approvals"), problems: b(f, "pref_problems"), posted: b(f, "pref_posted") })]);
    await audit(user.id, "alerts.updated", "business", businessId, { email: Boolean(email) });
    return withParam("/marketing#alerts", "ok", email ? "Alerts saved." : "Alerts saved. Add an email address to get them.");
  });
}

export async function approvePlanAction(f: FormData) {
  const started = Date.now();
  const { user, businessId } = await requireUser();
  const id = s(f, "project_id");
  await act(`/projects/${id}`, async () => {
    await limitCostly(user.id);
    await auto.approvePlan(id, businessId, user.id);
    keepMoving(id, started);
    return withParam(`/projects/${id}`, "ok", "Plan approved. Rendering has started.");
  });
}

// ------------------------------------------------------------- video text, caption and voice (AM4-11 to AM4-13)

/**
 * Every caption-style field the caption designer sends. Empty means "automatic"
 * (null) for the optional colors and placement. Details are read only when the
 * form shows them.
 */
function styleFromForm(f: FormData): Partial<CaptionStyle> {
  const opt = (k: string) => (f.has(k) ? s(f, k) || null : undefined);
  const raw: Record<string, unknown> = {
    text_mode: f.has("text_mode") ? s(f, "text_mode") : undefined,
    preset: f.has("preset") ? (PRESETS.includes(s(f, "preset") as never) ? s(f, "preset") : null) : undefined,
    position: f.has("position") ? s(f, "position") : undefined,
    size: f.has("size") ? s(f, "size") : undefined,
    color: f.has("color") ? s(f, "color") : undefined,
    font: f.has("font") ? s(f, "font") : undefined,
    caption_position: opt("caption_position"),
    text_color: opt("text_color"),
    background: f.has("background") ? s(f, "background") : undefined,
    bg_color: opt("bg_color"),
    bg_opacity: f.has("bg_opacity") ? (s(f, "bg_opacity") ? Number(s(f, "bg_opacity")) : null) : undefined,
    animation: f.has("animation") ? s(f, "animation") : undefined,
    highlight_color: opt("highlight_color"),
    uppercase: f.has("style_fields") ? b(f, "uppercase") : undefined,
    details: f.has("has_details") ? { offer: b(f, "detail_offer"), address: b(f, "detail_address"), hours: b(f, "detail_hours"), cta: b(f, "detail_cta") } : undefined,
  };
  const full = normalizeCaptionStyle(raw);
  // Only the fields the form actually sent.
  return Object.fromEntries(Object.keys(raw).filter((k) => raw[k] !== undefined).map((k) => [k, full[k as keyof CaptionStyle]])) as Partial<CaptionStyle>;
}

export async function saveTextStyleAction(f: FormData) {
  const { user, businessId } = await requireUser();
  await act("/profile#video-text", async () => {
    const before = normalizeCaptionStyle((await getBusiness(businessId)).caption_style);
    const style: CaptionStyle = normalizeCaptionStyle({ ...before, ...styleFromForm(f) });
    await q("UPDATE business_profiles SET caption_style = $2 WHERE id = $1", [businessId, json(style)]);
    await audit(user.id, "caption_style.updated", "business", businessId, style);
    return withParam("/profile#video-text", "ok", "Caption style saved. It applies to new videos; to change a video you already have, open it and use Advanced editor.");
  });
}

export async function saveCaptionPrefsAction(f: FormData) {
  const { user, businessId } = await requireUser();
  await act("/profile#caption", async () => {
    const prefs = normalizeCaptionPrefs({
      length: s(f, "length"),
      emoji: s(f, "emoji"),
      tone: s(f, "tone"),
      signature: s(f, "signature"),
      always_hashtags: s(f, "always_hashtags"),
      banned: s(f, "banned"),
    });
    if (prefs.signature) {
      // The signature is checked by the fact validator: a price or time in it must trace to a source.
      const r = validateFacts([{ field: "signature line", text: prefs.signature }], await factSourcesFor(businessId));
      if (!r.ok) throw new UserError(`${describeUnsupported(r.unsupported)}. Add it to your profile or an active promotion first.`);
    }
    await q("UPDATE business_profiles SET caption_prefs = $2 WHERE id = $1", [businessId, json(prefs)]);
    await audit(user.id, "caption_prefs.updated", "business", businessId);
    return withParam("/profile#caption", "ok", "Caption preferences saved.");
  });
}

export async function saveVoiceAction(f: FormData) {
  const { user, businessId } = await requireUser();
  await act("/profile#voice", async () => {
    const id = s(f, "voice_id");
    if (!VETTED_VOICES.some((v) => v.id === id)) throw new UserError("Choose one of the listed voices.");
    const before = normalizeVoice((await getBusiness(businessId)).voice);
    const style = s(f, "style") as VoiceStyle;
    const voice = normalizeVoice({ voice_id: id, style, speed: Number(s(f, "speed") || 1), stability: style in VOICE_STYLE_STABILITY ? VOICE_STYLE_STABILITY[style] : before.stability, similarity: before.similarity, mode: s(f, "mode") || before.mode });
    await q("UPDATE business_profiles SET voice = $2 WHERE id = $1", [businessId, json(voice)]);
    await audit(user.id, "voice.updated", "business", businessId, voice);
    // Q15: a voice change applies from the next run and is announced on the status panel.
    return withParam("/profile#voice", "ok", "Voice saved. It applies from the next video.");
  });
}

export async function retryVoiceAction(f: FormData) {
  const { user, businessId } = await requireUser();
  const id = s(f, "project_id");
  await act(`/projects/${id}`, async () => {
    await limitCostly(user.id);
    const fv = await retryVoiceover(id, businessId, user.id);
    return fv.voice_status === "failed" ? withParam(`/projects/${id}`, "error", `The voiceover still failed: ${fv.voice_detail ?? "unknown error"}`) : withParam(`/projects/${id}`, "ok", "Voiceover added. Check the video again.");
  });
}

export async function regenerateCaptionAction(f: FormData) {
  const { user, businessId } = await requireUser();
  const id = s(f, "project_id");
  const back = s(f, "back").startsWith(`/projects/${id}`) ? s(f, "back") : `/projects/${id}`;
  await act(back, async () => {
    await limitCostly(user.id);
    await sb.regenerateCaption(id, businessId, user.id, s(f, "instruction"));
    return withParam(back, "ok", "New caption written.");
  });
}

// ------------------------------------------------------------- calendar (AM4-15)

function calendarInput(f: FormData) {
  const kind = s(f, "kind") as "event" | "holiday" | "closure" | "note";
  return {
    title: s(f, "title"),
    kind,
    start_date: s(f, "start_date"),
    end_date: s(f, "end_date") || s(f, "start_date"),
    repeat_yearly: b(f, "repeat_yearly"),
    use_in_videos: b(f, "use_in_videos"),
    lead_days: Number(s(f, "lead_days") || 7),
    notes: s(f, "notes"),
  };
}

export async function addCalendarItemAction(f: FormData) {
  const { user, businessId } = await requireUser();
  await act("/calendar", async () => {
    await cal.addItem(businessId, user.id, calendarInput(f));
    return withParam("/calendar", "ok", "Added to your calendar.");
  });
}

export async function updateCalendarItemAction(f: FormData) {
  const { user, businessId } = await requireUser();
  await act("/calendar", async () => {
    await cal.updateItem(businessId, user.id, s(f, "id"), calendarInput(f));
    return withParam("/calendar", "ok", "Saved.");
  });
}

export async function deleteCalendarItemAction(f: FormData) {
  const { user, businessId } = await requireUser();
  await act("/calendar", async () => cal.deleteItem(businessId, user.id, s(f, "id")));
}

export async function muteBuiltinAction(f: FormData) {
  const { user, businessId } = await requireUser();
  await act("/calendar", async () => cal.setMuted(businessId, user.id, s(f, "builtin_id"), s(f, "muted") === "true"));
}

/** Pre-production: run Automatic Mode right now, then move its jobs forward. */
export async function runNowAction() {
  const started = Date.now();
  const { user, businessId } = await requireUser();
  await act("/marketing#test", async () => {
    await limitCostly(user.id);
    const run = await auto.runNowForTesting(businessId, user.id);
    if (run.outcome === "skipped") return withParam("/marketing#test", "error", `The run was skipped: ${run.skip_reason ?? "not eligible"}`);
    if (driveNeeded()) keepMoving(run.project_id, started);
    else await tick();
    return withParam("/marketing#test", "ok", "Automatic run started. Rendering continues in the background; open the project below to follow it.");
  });
}

/** Pre-production: process queued renders, assembly and posting right away instead of waiting for the next tick. */
export async function advanceNowAction() {
  await requireUser();
  await act("/marketing#test", async () => {
    await tick();
    return withParam("/marketing#test", "ok", "Jobs moved forward.");
  });
}

export async function pauseAction(f: FormData) {
  const { user, businessId } = await requireUser();
  await act("/marketing", async () => auto.setPaused(businessId, user.id, s(f, "paused") === "true"));
}

export async function steerAction(f: FormData) {
  const { user, businessId } = await requireUser();
  await act("/marketing#steer", async () => {
    const start = s(f, "start_date") || new Date().toISOString().slice(0, 10);
    let end = s(f, "end_date");
    const weeks = Number(s(f, "weeks"));
    if (!end && weeks > 0) end = new Date(Date.parse(start) + weeks * 7 * 86_400_000 - 86_400_000).toISOString().slice(0, 10);
    const r = await setSteer(businessId, user.id, s(f, "direction"), start, end);
    return r.warning ? withParam("/marketing#steer", "warn", r.warning) : withParam("/marketing#steer", "ok", "Steer set.");
  });
}

export async function endSteerAction() {
  const { user, businessId } = await requireUser();
  await act("/marketing#steer", async () => endSteer(businessId, user.id));
}

export async function disconnectAction() {
  const { user, businessId } = await requireUser();
  await act("/marketing", async () => disconnect(businessId, user.id));
}

// ------------------------------------------------------------- staff

export async function reviewerApproveAction(f: FormData) {
  const staff = await requireSignedIn();
  await act("/staff/review", async () => {
    const r = await review.reviewerApprove(s(f, "final_video_id"), staff.id, s(f, "notes"));
    return withParam("/staff/review", r.queued ? "ok" : "warn", r.queued ? "Approved and queued to post." : `Approved, but held in the owner's suite: ${r.reason}`);
  });
}

export async function reviewerRejectAction(f: FormData) {
  const staff = await requireSignedIn();
  await act("/staff/review", async () => review.reviewerReject(s(f, "final_video_id"), staff.id, s(f, "notes")));
}

export async function sendBackAction(f: FormData) {
  const staff = await requireSignedIn();
  await act("/staff/review", async () => review.sendSceneBack(s(f, "scene_id"), s(f, "model_id"), staff.id, s(f, "notes"), s(f, "final_video_id") || null));
}

export async function technicalDecisionAction(f: FormData) {
  const staff = await requireSignedIn();
  await act("/staff/review", async () => review.technicalDecision(s(f, "final_video_id"), staff.id, s(f, "decision") === "approve", s(f, "notes")));
}

export async function rejectProjectAction(f: FormData) {
  const staff = await requireSignedIn();
  await act("/staff/review", async () => review.rejectStuckProject(s(f, "project_id"), staff.id, s(f, "notes") || "Rejected in review"));
}

export async function gradeAction(f: FormData) {
  const staff = await requireSignedIn();
  const back = s(f, "back") || "/staff/review";
  await act(back, async () => review.gradeDecision(s(f, "decision_id"), s(f, "grade") === "agree" ? "agree" : "disagree", staff.id));
}

export async function toggleModelAction(f: FormData) {
  const staff = await requireSignedIn();
  await act("/staff/registry", async () => registry.setEnabled(s(f, "model_id"), s(f, "enabled") === "true", staff.id));
}

export async function pinAction(f: FormData) {
  const staff = await requireSignedIn();
  await act("/staff/registry#pins", async () => registry.setPin(s(f, "shot_type"), s(f, "model_id") || null, s(f, "fallback_model_id") || null, staff.id));
}

export async function evaluationAction(f: FormData) {
  const staff = await requireSignedIn();
  await act("/staff/registry", async () => {
    const list = (k: string) => s(f, k).split(",").map((x) => x.trim()).filter(Boolean);
    const scores = s(f, "test_scores")
      .split("\n")
      .map((l) => l.split(",").map((x) => Number(x.trim())))
      .filter((r) => r.length >= 5 && r.every((n) => Number.isFinite(n)))
      .map(([scene, fidelity, realism, motion, artifacts]) => ({ scene, fidelity, realism, motion, artifacts }));
    const status = s(f, "status") as "usable" | "usable_with_caveats" | "not_usable";
    const r = await registry.saveEvaluation(
      s(f, "model_id"),
      {
        status,
        status_reason: s(f, "status_reason"),
        pros: s(f, "pros"),
        cons: s(f, "cons"),
        best_for: list("best_for"),
        avoid_for: list("avoid_for"),
        prompt_guidelines: s(f, "prompt_guidelines"),
        evidence_links: list("evidence_links"),
        evaluator: s(f, "evaluator") || staff.email,
        evaluated_on: s(f, "evaluated_on") || new Date().toISOString().slice(0, 10),
        test_scores: scores,
        observations: [],
      },
      staff.id,
    );
    const note = r.ruleSaysUsable === (status !== "not_usable") ? "Evaluation saved." : `Evaluation saved. Note: the proposed usable rule (start image and average fidelity of 4+) says ${r.ruleSaysUsable ? "usable" : "not usable"}.`;
    return withParam("/staff/registry", "ok", note);
  });
}

export async function revokeAutopostAction(f: FormData) {
  const staff = await requireSignedIn();
  await act("/staff/ops", async () => auto.setAutopostRevoked(s(f, "business_id"), staff.id, s(f, "revoked") === "true"));
}

export async function globalAutopostAction(f: FormData) {
  const staff = await requireSignedIn();
  await act("/staff/ops", async () => auto.setAutopostGlobal(staff.id, s(f, "enabled") === "true"));
}

export async function tickNowAction() {
  await requireSignedIn();
  await act("/staff/ops", async () => {
    const r = await tick();
    return withParam("/staff/ops", "ok", `Tick: ${JSON.stringify(r)}`);
  });
}

// ------------------------------------------------------------- advanced editor

const editorPage = (id: string) => `/projects/${id}/editor`;
/** Where an editor action returns: the video page or the advanced editor of the same project. */
const editorBack = (f: FormData, id: string) => {
  const b = s(f, "back");
  return b === `/projects/${id}` || b === editorPage(id) ? b : editorPage(id);
};

/** What the owner is told after an editor change: exactly what is redone, and what is not. */
function editorOutcome(id: string, r: editor.EditorResult, started: number, page = editorPage(id)): string {
  if (r.kind === "render") {
    keepMoving(id, started);
    const list = r.rerender.length === 1 ? `scene ${r.rerender[0]}` : `scenes ${r.rerender.join(", ")}`;
    return withParam(page, "ok", r.rerender.length ? `Re-animating ${list} only. Every other scene is reused; the new video will be ready in a few minutes.` : "Updating the video from the scenes you already have. No scene is re-animated.");
  }
  if (r.kind === "reassemble" && r.reassemble) {
    const { versionId, style } = r.reassemble;
    after(() => editor.reassembleForEditor(versionId, style));
    return withParam(page, "ok", "Updating the video from the scenes you already have. No scene is re-animated.");
  }
  if (r.kind === "composing") return withParam(page, "ok", "Rample is making a new track for this video. It takes a minute or two; the video updates on its own when the track is ready.");
  if (r.kind === "saved") return withParam(page, "ok", "Saved. The video itself did not need to change.");
  return withParam(page, "warn", "Nothing changed.");
}

function editorError(e: unknown): never {
  if (e instanceof sb.ValidationFailure) throw new UserError(`The change was not made:\n${e.errors.map((x) => `• ${explainEditError(x)}`).join("\n")}`);
  throw e;
}

/** Voiceover, on-screen text, text style and caption, saved from the editor's forms. */
export async function editorSaveAction(f: FormData) {
  const started = Date.now();
  const { user, businessId } = await requireUser();
  const id = s(f, "project_id");
  await act(editorPage(id), async () => {
    await limitCostly(user.id);
    const scenes: sb.EditorSceneChange[] = [];
    for (const [k, v] of f.entries()) {
      const m = /^(vo|ost)_(\d+)$/.exec(k);
      if (!m) continue;
      const order = Number(m[2]);
      let c = scenes.find((x) => x.scene_order === order);
      if (!c) scenes.push((c = { scene_order: order }));
      if (m[1] === "vo") c.voiceover = String(v);
      else c.on_screen_text = String(v);
    }
    const pick = <T extends string>(key: string, allowed: readonly T[]) => (allowed.includes(s(f, key) as T) ? (s(f, key) as T) : undefined);
    const style = f.has("text_mode") || f.has("style_fields") ? styleFromForm(f) : undefined;
    const cleanStyle = style && Object.keys(style).length ? style : undefined;
    // This video's voice: "default" follows the business voice.
    const voice = f.has("voice_fields") ? (s(f, "voice_choice") === "custom" ? normalizeVideoVoice({ voice_id: s(f, "voice_id"), style: s(f, "voice_style"), speed: s(f, "voice_speed") }) : null) : undefined;
    try {
      const r = await editor.applyEditorChange(id, businessId, user.id, {
        note: s(f, "note") || "Edited in the advanced editor",
        scenes,
        voiceMode: pick("voice_mode", ["continuous", "per_scene"] as const),
        style: cleanStyle as editor.EditorChange["style"],
        caption: f.has("caption") ? { caption: s(f, "caption"), hashtags: s(f, "hashtags") } : undefined,
        voice,
      });
      return editorOutcome(id, r, started);
    } catch (e) {
      editorError(e);
    }
  });
}

/** Redo a scene as it is, or replace it with a new description and/or photo. Only that scene is re-animated. */
export async function editorSceneAction(f: FormData) {
  const started = Date.now();
  const { user, businessId } = await requireUser();
  const id = s(f, "project_id");
  await act(editorPage(id), async () => {
    await limitCostly(user.id);
    const order = Number(s(f, "scene_order"));
    const replace = s(f, "op") === "replace";
    const change: sb.EditorSceneChange = replace
      ? { scene_order: order, motion_prompt: s(f, "description") || undefined, background_asset_id: s(f, "background_asset_id") || undefined, redo: true }
      : { scene_order: order, redo: true };
    if (replace && !change.motion_prompt && !change.background_asset_id) throw new UserError("Describe the new scene or pick a different photo.");
    try {
      const r = await editor.applyEditorChange(id, businessId, user.id, { note: replace ? `Replaced scene ${order}` : `New take of scene ${order}`, scenes: [change] });
      return editorOutcome(id, r, started);
    } catch (e) {
      editorError(e);
    }
  });
}

/** "Ask Rample": plan the change (one Claude call) and show it before anything changes. */
export async function editorAskAction(f: FormData) {
  const { user, businessId } = await requireUser();
  const id = s(f, "project_id");
  const page = editorBack(f, id);
  await act(`${page}#ask`, async () => {
    await limitCostly(user.id);
    const pending = await editor.planEdit(id, businessId, user.id, s(f, "instruction"));
    const nothing = !pending.plan.scenes.length && !pending.plan.voice_mode && pending.plan.caption === null && pending.plan.hashtags === null && !pending.plan.text_style && !pending.plan.music && !pending.plan.voice;
    // Nothing to apply: do not leave an empty plan with a "Make this change" button behind.
    if (nothing) await editor.discardPendingEdit(id, businessId);
    return withParam(`${page}#ask`, nothing ? "warn" : "ok", nothing ? pending.plan.cannot_do ?? "Rample did not find anything to change. Try saying it another way." : "Here is the plan. Check it, then apply it.");
  });
}

export async function editorApplyPlanAction(f: FormData) {
  const started = Date.now();
  const { user, businessId } = await requireUser();
  const id = s(f, "project_id");
  const page = editorBack(f, id);
  await act(`${page}#ask`, async () => {
    await limitCostly(user.id);
    try {
      return editorOutcome(id, await editor.applyPendingEdit(id, businessId, user.id), started, page);
    } catch (e) {
      editorError(e);
    }
  });
}

export async function editorDiscardPlanAction(f: FormData) {
  const { businessId } = await requireUser();
  const id = s(f, "project_id");
  const page = editorBack(f, id);
  await act(`${page}#ask`, async () => editor.discardPendingEdit(id, businessId));
}


// ------------------------------------------------------------- music

const moodOf = (v: string): Mood | null => ((MOODS as readonly string[]).includes(v) ? (v as Mood) : null);
/** Where a music form returns: My business or Auto-posting. */
const musicBack = (f: FormData) => (s(f, "back") === "/marketing#music" ? "/marketing#music" : "/profile#music");

/** The business music settings (every new video, automatic ones included). */
export async function saveMusicSettingsAction(f: FormData) {
  const { user, businessId } = await requireUser();
  const back = musicBack(f);
  await act(back, async () => {
    const change: Partial<MusicSettings> = {};
    if (f.has("music_mode")) change.mode = s(f, "music_mode") as MusicSettings["mode"];
    if (f.has("music_mood")) change.mood = moodOf(s(f, "music_mood")) ?? "auto";
    if (f.has("music_track_id")) change.track_id = s(f, "music_track_id") || null;
    if (f.has("music_volume")) change.volume = (VOLUMES as readonly string[]).includes(s(f, "music_volume")) ? (s(f, "music_volume") as MusicSettings["volume"]) : "medium";
    if (f.has("music_fields")) {
      change.fade_in = b(f, "music_fade_in");
      change.fade_out = b(f, "music_fade_out");
      change.duck = b(f, "music_duck");
    }
    if (f.has("music_ai_field")) change.ai = b(f, "music_ai");
    if (change.mode === "my_track" && !change.track_id) throw new UserError("Pick the track to use, or choose “Rample picks”.");
    await music.saveBusinessMusic(businessId, change, user.id);
    return withParam(back, "ok", "Music saved. It applies to new videos, automatic ones included. To change a video you already have, open it and use Change the music.");
  });
}

/** This video's music, from the advanced editor (only the sound changes; no scene is re-made). */
export async function editorMusicAction(f: FormData) {
  const started = Date.now();
  const { user, businessId } = await requireUser();
  const id = s(f, "project_id");
  const page = editorBack(f, id);
  await act(`${page}#music`, async () => {
    await limitCostly(user.id);
    const mode = s(f, "music_mode");
    const set = mode === "default" ? null : normalizeVideoMusic({
      mode,
      mood: moodOf(s(f, "music_mood")),
      track_id: s(f, "music_track_id") || null,
      volume: s(f, "music_volume") || null,
      fade_in: f.has("music_fields") ? b(f, "music_fade_in") : null,
      fade_out: f.has("music_fields") ? b(f, "music_fade_out") : null,
      duck: f.has("music_fields") ? b(f, "music_duck") : null,
    });
    const compose = s(f, "op") === "compose" ? (moodOf(s(f, "compose_mood")) ?? moodOf(s(f, "music_mood")) ?? set?.mood ?? "upbeat") : null;
    try {
      const r = await editor.applyEditorChange(id, businessId, user.id, { note: compose ? "New music track" : "Changed the music", music: { set: compose ? undefined : set, compose } });
      return editorOutcome(id, r, started, `${page}#music`);
    } catch (e) {
      editorError(e);
    }
  });
}

/** One piece of a music upload (pieces keep each request small). */
export async function uploadMusicChunkAction(f: FormData): Promise<{ ok: boolean; message?: string }> {
  const { businessId } = await requireUser();
  const chunk = f.get("chunk");
  try {
    if (!(chunk instanceof File)) throw new UserError("No file data arrived.");
    await music.putUploadChunk(businessId, s(f, "upload_id"), Number(s(f, "index")), Buffer.from(await chunk.arrayBuffer()));
    return { ok: true };
  } catch (e) {
    return { ok: false, message: messageOf(e) };
  }
}

/** Joins an uploaded track and adds it to the owner's music; optionally uses it for every video. */
export async function finishMusicUploadAction(f: FormData) {
  const { user, businessId } = await requireUser();
  const back = musicBack(f);
  await act(back, async () => {
    const row = await music.finishUpload({ businessId, actor: user.id, uploadId: s(f, "upload_id"), parts: Number(s(f, "parts")), title: s(f, "title"), rights: b(f, "rights"), mood: moodOf(s(f, "mood")) });
    if (b(f, "use_for_all")) await music.saveBusinessMusic(businessId, { mode: "my_track", track_id: row.id }, user.id);
    return withParam(back, "ok", b(f, "use_for_all") ? `“${row.title}” was added and will play in every new video.` : `“${row.title}” was added to your music.`);
  });
}

export async function deleteMusicTrackAction(f: FormData) {
  const { user, businessId } = await requireUser();
  const back = musicBack(f);
  await act(back, async () => {
    await music.deleteTrack(businessId, s(f, "track_id"), user.id);
    return withParam(back, "ok", "Track removed. Videos already made keep their sound.");
  });
}
