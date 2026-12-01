import Link from "next/link";
import {
  answerQuestionAction,
  captionAction,
  deleteProjectAction,
  editBriefAction,
  exportAction,
  feedbackAction,
  generateStoryboardAction,
  postManualAction,
  reviseChatAction,
  approvePlanAction,
  continueManuallyAction,
  regenerateCaptionAction,
  restyleAction,
  retryPostAction,
  retryPrepareAction,
  retryVoiceAction,
} from "../../actions";
import { normalizeCaptionStyle, PRESETS } from "@/lib/core/caption-style";
import { ApproveGate } from "@/components/ApproveGate";
import { AutoRefresh } from "@/components/AutoRefresh";
import { Flash } from "@/components/Flash";
import { Icon } from "@/components/Icon";
import { Page } from "@/components/Page";
import { Submit } from "@/components/Submit";
import { canApprove, canEdit } from "@/lib/core/pipeline-rules";
import { requireUser } from "@/lib/server/auth";
import { maybe, q } from "@/lib/server/db";
import { latestFinalVideo } from "@/lib/server/pipeline/assemble";
import { getProject, getScenes, latestVersion, type Version } from "@/lib/server/pipeline/storyboard";
import { getAssets, getBusiness, getRegistry } from "@/lib/server/repo";
import { signedUrl } from "@/lib/server/storage";
import { fmtUsd, projectCosts } from "@/lib/server/usage";
import { badgeClass, fmtDate, STATUS_LABEL, thumbUrl } from "@/lib/server/views";

// Approving runs the render driver after the response (see approveAction), within this limit.
export const maxDuration = 300;

const ROLE_LABEL: Record<string, string> = { hook: "Hook", showcase: "Showcase", proof: "Proof", cta: "Call to action" };
const JOB_LABEL: Record<string, string> = { queued: "Queued", publishing: "Posting…", published: "Posted", held: "Held", failed: "Failed" };
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;
const short = (t: string, n = 80) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);

/**
 * One project, shown as the screen for where it is in the Figma flow:
 * Brief → Manual mode (shots) → Creating your video → Your video is ready → Posting results → Posted.
 * ?view=shots opens Manual mode on a finished video, ?view=results the results page, ?v=N an older version.
 */
export default async function ProjectPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const { businessId } = await requireUser();
  const { id } = await params;
  const sp = await searchParams;
  const p = await getProject(id, businessId);
  const latest = await latestVersion(id);
  const versions = await q<Version>("SELECT * FROM storyboard_versions WHERE project_id = $1 ORDER BY version DESC", [id]);
  const shown = (sp.v && versions.find((v) => v.version === Number(sp.v))) || latest;
  const scenes = shown ? await getScenes(shown.id) : [];
  const assets = await getAssets(businessId);
  const assetMap = new Map(assets.map((a) => [a.id, a]));
  const registry = await getRegistry();
  const modelName = (m: string | null) => registry.find((x) => x.model_id === m)?.display_name ?? m ?? "";
  const jobs = await q<{ scene_id: string; model_id: string; status: string; attempt_number: number; submitted_at: Date | null; finished_at: Date | null; credits_used: number; estimated_credits: number; failure_kind: string | null }>(
    "SELECT * FROM render_jobs WHERE project_id = $1 ORDER BY created_at",
    [id],
  );
  const fv = await latestFinalVideo(id);
  const feedback = fv ? await maybe<{ thumb: string; reason: string | null; stars: number | null }>("SELECT * FROM video_feedback WHERE final_video_id = $1", [fv.id]) : null;
  const publishJob = fv ? await maybe<{ status: string; permalink: string | null; error: string | null; next_attempt_at: Date | null; published_at: Date | null; attempt_number: number }>("SELECT * FROM publish_jobs WHERE final_video_id = $1", [fv.id]) : null;
  const checks = fv ? await q<{ check_name: string; passed: boolean; detail: string; created_at: Date }>("SELECT * FROM check_results WHERE final_video_id = $1 ORDER BY created_at DESC LIMIT 16", [fv.id]) : [];
  const editable = shown && latest && shown.id === latest.id && canEdit(latest).ok && p.origin !== "auto";
  const approvable = shown && latest && p.origin !== "auto" && canApprove(shown, latest.version).ok;
  const working = ["rendering", "assembling", "qa"].includes(p.status);
  const run = p.run_id ? await maybe<{ status: string; created_at: Date }>("SELECT status, created_at FROM automation_runs WHERE id = $1", [p.run_id]) : null;
  const awaitingPlan = run?.status === "awaiting_plan";
  const why = p.idea_context?.why;
  const usedStyle = fv?.caption_style_used ? normalizeCaptionStyle(fv.caption_style_used) : null;
  const qaChecks = shown ? await q<{ scene_id: string; fidelity: number; issues: string[]; verdict: string; notes: string }>("SELECT * FROM visual_checks WHERE storyboard_version_id = $1 ORDER BY created_at DESC", [shown.id]) : [];
  const changeable = fv && fv.file_path && fv.publish_state !== "posted" && scenes.every((s) => s.clip_path);
  const brief = p.improved_brief;
  const back = `/projects/${id}`;
  const technicalOk = fv ? ["passed", "person_approved"].includes(fv.technical_check_status) : false;
  const canPostManual = fv && (p.origin !== "auto" || fv.publish_state === "held") && fv.publish_state !== "posted" && (technicalOk || fv.voice_status === "failed");
  const cost = (await projectCosts([id])).get(id) ?? { video: 0, claude: 0, voice: 0, total: 0 };
  const modeLabel = p.origin === "auto" ? "Scheduled (Automatic Mode)" : p.autopilot ? "Create & post automatically" : p.origin === "suggested" ? "From Suggest ideas" : "Manual mode";
  const firstPhoto = scenes[0] ? assetMap.get(scenes[0].background_asset_id) : undefined;
  const posterSrc = fv?.poster_path ? signedUrl(fv.poster_path, 3600) : firstPhoto ? thumbUrl(firstPhoto.crop_path) : null;
  const runtime = Number(fv?.duration_s ?? shown?.runtime_s ?? 0);

  // Rample is writing the brief (and, for Create & post automatically, the storyboard) in the background.
  const beforeRender = !latest || ["draft", "revised"].includes(latest.state);
  const prepFailed = Boolean(p.failure_reason) && ["brief", "storyboard"].includes(p.status) && beforeRender;
  const preparing = !p.failure_reason && p.origin !== "auto" && (!brief || (p.autopilot && beforeRender));
  const preparingAuto = preparing && p.autopilot;
  const prepStalled = preparing && Date.now() - new Date(p.updated_at).getTime() > 4 * 60_000;

  // Which screen of the flow this project is on.
  type Stage = "brief" | "manual" | "generating" | "ready" | "posting" | "posted";
  let stage: Stage;
  if (preparingAuto) stage = "generating";
  else if (!latest) stage = "brief";
  else if (sp.v || sp.view === "shots" || ["draft", "revised"].includes(latest.state)) stage = "manual";
  else if (working || ["approved", "rendering", "in_review"].includes(latest.state) || !fv?.file_path) stage = "generating";
  else if (sp.view === "results" || fv.publish_state === "posted") stage = "posted";
  else if (publishJob && ["queued", "publishing", "failed"].includes(publishJob.status)) stage = "posting";
  else stage = "ready";

  const TITLES: Record<Stage, string> = {
    brief: "Brief",
    manual: "Manual mode",
    generating: "Creating your video",
    ready: "Your video is ready",
    posting: "Posting results",
    posted: fv?.publish_state === "posted" ? "Posted" : "Results",
  };
  const isPosted = fv?.publish_state === "posted";
  const deleteForm = (label = "Delete", cls = "danger sm") => (
    <form action={deleteProjectAction}>
      <input type="hidden" name="project_id" value={id} />
      <Submit className={cls} confirm="Delete this whole project? In-flight renders are cancelled where the provider allows it.">{label}</Submit>
    </form>
  );
  const actions =
    stage === "manual" ? <><span className="btn blue sm" aria-hidden="true"><Icon name="pencil" size="sm" /> Manual mode</span>{deleteForm()}</>
    : stage === "ready" ? <>{editable && <Link href={`${back}?view=shots`} className="btn outline"><Icon name="pencil" size="sm" /> Edit manually</Link>}{deleteForm()}</>
    : stage === "posted" || stage === "posting" ? <><Link href="/dashboard" className="btn primary"><Icon name="plus" size="sm" /> Create new video</Link>{deleteForm()}</>
    : stage === "brief" ? deleteForm()
    : null;

  // ------------------------------------------------------------ shared pieces
  const summaryCard = (
    <div className="card">
      {posterSrc ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img className="summary-media" src={posterSrc} alt="" />
      ) : <div className="summary-media" />}
      <h3 style={{ margin: "16px 0 4px" }}>{p.title}</h3>
      {p.original_prompt && <p className="small muted">“{p.original_prompt}”</p>}
      <div className="kv">
        <div><span className="k">Length</span><span className="v">{runtime ? `${runtime.toFixed(runtime % 1 ? 1 : 0)}s` : "—"}</span></div>
        <div><span className="k">Shots</span><span className="v">{scenes.length || "—"}</span></div>
        <div><span className="k">Platforms</span><span className="v">Instagram Reels</span></div>
        <div><span className="k">Mode</span><span className="v">{modeLabel}</span></div>
        <div title={`Video renders ${fmtUsd(cost.video)} + Rample ${fmtUsd(cost.claude)} + voice ${fmtUsd(cost.voice)}`}><span className="k">API cost so far</span><span className="v">{fmtUsd(cost.total)}</span></div>
      </div>
      <p className="small muted" style={{ marginBottom: 0 }}>Video renders {fmtUsd(cost.video)} · Rample {fmtUsd(cost.claude)} · voice {fmtUsd(cost.voice)}</p>
    </div>
  );

  const videoAlerts = fv && (
    <>
      {fv.held_reason && <div className="alert warn">{fv.publish_state === "held" || fv.publish_state === "awaiting_approval" ? "Held: " : ""}{fv.held_reason}</div>}
      {fv.voice_status === "failed" && (
        <form action={retryVoiceAction} className="alert error stack">
          <input type="hidden" name="project_id" value={id} />
          <span><strong>The voiceover could not be generated.</strong> {fv.voice_detail}</span>
          {changeable && <div><Submit>Retry voiceover</Submit></div>}
        </form>
      )}
      {fv.voice_status === "builtin" && <div className="small alert warn">This video uses the basic built-in voice. {changeable && <span>Connect ElevenLabs, then <form action={retryVoiceAction} className="inline"><input type="hidden" name="project_id" value={id} /><button type="submit" className="ghost sm">retry the voiceover</button></form>.</span>}</div>}
      {fv.qa_verdict && fv.qa_verdict !== "skipped" && (
        <p className="small">Visual check: <span className={badgeClass(fv.qa_verdict === "pass" ? "passed" : fv.qa_verdict === "borderline" ? "borderline" : "failed")}>{fv.qa_verdict}</span> <span className="muted">{fv.qa_detail}</span>
          {p.origin !== "auto" && fv.qa_verdict !== "pass" && <span className="muted"> (a warning only: watch the video before posting)</span>}
        </p>
      )}
      {fv.publish_state === "awaiting_approval" && fv.expires_at && <p className="small muted">Expires {fmtDate(fv.expires_at)} if not approved.</p>}
      {fv.technical_check_status === "failed" && <div className="alert warn">The video failed its technical check after a reassembly and is with the Rample team.</div>}
    </>
  );

  const feedbackForm = fv && !feedback && technicalOk && (
    <form action={feedbackAction} className="card stack">
      <input type="hidden" name="final_video_id" value={fv.id} />
      <input type="hidden" name="back" value={back} />
      <strong>{fv.publish_state === "awaiting_approval" ? "Approve this video for posting?" : "How did this video turn out?"}</strong>
      <div className="row">
        <label className="row" style={{ fontWeight: 400 }}><input type="radio" name="thumb" value="up" required /> 👍 {fv.publish_state === "awaiting_approval" ? "Approve and post" : "Thumbs up"}</label>
        <label className="row" style={{ fontWeight: 400 }}><input type="radio" name="thumb" value="down" /> 👎 {fv.publish_state === "awaiting_approval" ? "Don't post" : "Thumbs down"}</label>
      </div>
      <label htmlFor="reason">Why not? (required for a thumbs down)</label>
      <textarea id="reason" name="reason" placeholder="What was wrong with it?" />
      <div className="stars">
        Rating:{[1, 2, 3, 4, 5].map((n) => <label key={n}><input type="radio" name="stars" value={n} />{n}★</label>)}
      </div>
      {p.origin === "auto" && <label className="row" style={{ fontWeight: 400 }}><input type="checkbox" name="redo" /> Ask for a redo</label>}
      <Submit className="primary">Submit</Submit>
    </form>
  );
  const feedbackCard = feedback && (
    <div className="card small">
      <strong>Your rating</strong>
      <p>{feedback.thumb === "up" ? "👍 Thumbs up" : "👎 Thumbs down"}{feedback.stars ? ` · ${"★".repeat(feedback.stars)}${"☆".repeat(5 - feedback.stars)}` : ""}</p>
      {feedback.reason && <p className="muted">{feedback.reason}</p>}
    </div>
  );
  const approvalInChoice = fv && p.origin === "auto" && fv.publish_state === "awaiting_approval" && !feedback && technicalOk;

  const checksDetails = (
    <>
      {qaChecks.length > 0 && (
        <details className="card small">
          <summary>Visual check by scene</summary>
          <ul>{qaChecks.map((c, i) => <li key={i}>Scene {scenes.find((x) => x.id === c.scene_id)?.scene_order ?? "?"}: {c.verdict}, fidelity {c.fidelity}/5{c.issues.length ? ` (${c.issues.join(", ").replace(/_/g, " ")})` : ""}. {c.notes}</li>)}</ul>
        </details>
      )}
      {checks.length > 0 && (
        <details className="card small">
          <summary>Checks</summary>
          <ul>{checks.map((c, i) => <li key={i}>{c.passed ? "✓" : "✗"} {c.check_name.replace(/_/g, " ")}: {c.detail}</li>)}</ul>
        </details>
      )}
    </>
  );

  const downloadForm = fv && fv.file_path && (
    <form action={exportAction}><input type="hidden" name="final_video_id" value={fv.id} /><Submit><Icon name="download" size="sm" /> Download</Submit></form>
  );

  const briefSummary = brief && (
    <details className="card">
      <summary><strong>Brief</strong></summary>
      <dl className="small">
        <dt><strong>Goal</strong></dt><dd>{brief.goal}</dd>
        <dt><strong>Offer</strong></dt><dd>{brief.offer ?? "None"}</dd>
        <dt><strong>Audience · tone</strong></dt><dd>{brief.audience} · {brief.tone}</dd>
        <dt><strong>Hook idea</strong></dt><dd>{brief.hook_idea}</dd>
        <dt><strong>Call to action</strong></dt><dd>{brief.call_to_action}</dd>
      </dl>
    </details>
  );

  // ------------------------------------------------------------ screens
  let body: React.ReactNode = null;

  if (stage === "brief") {
    body = (
      <div className="split">
        <div className="card">
          <div className="card-head"><h3>Brief</h3><span className="badge accent">Step 1 of 2 · then the storyboard</span></div>
          {!brief && !p.failure_reason && <p className="muted">Rample is writing the brief for this video. This page updates by itself; you can keep using the app meanwhile.</p>}
          {brief && (
            <>
              {p.brief_warnings.length > 0 && <div className="alert warn">{p.brief_warnings.map((w) => <div key={w}>{w}</div>)}</div>}
              {p.clarifying_question && (
                <form action={answerQuestionAction} className="card stack">
                  <input type="hidden" name="project_id" value={id} />
                  <label htmlFor="answer">One question: {p.clarifying_question}</label>
                  <input id="answer" name="answer" type="text" placeholder="Your answer (leave blank to skip)" />
                  <Submit>Answer</Submit>
                </form>
              )}
              <form action={editBriefAction} className="stack">
                <input type="hidden" name="project_id" value={id} />
                <div className="two">
                  <div><label htmlFor="goal">Goal</label><input id="goal" name="goal" type="text" defaultValue={brief.goal} /></div>
                  <div><label htmlFor="offer">Offer (leave blank if none)</label><input id="offer" name="offer" type="text" defaultValue={brief.offer ?? ""} /></div>
                  <div><label htmlFor="audience">Audience</label><input id="audience" name="audience" type="text" defaultValue={brief.audience} /></div>
                  <div><label htmlFor="tone">Tone</label><input id="tone" name="tone" type="text" defaultValue={brief.tone} /></div>
                  <div><label htmlFor="hook_idea">Hook idea</label><input id="hook_idea" name="hook_idea" type="text" defaultValue={brief.hook_idea} /></div>
                  <div><label htmlFor="call_to_action">Call to action</label><input id="call_to_action" name="call_to_action" type="text" defaultValue={brief.call_to_action} /></div>
                  <div><label htmlFor="target_length_s">Target length (10 to 15 s)</label><input id="target_length_s" name="target_length_s" type="number" min={10} max={15} defaultValue={brief.target_length_s} /></div>
                  <div><label htmlFor="must">Must-include facts (one per line)</label><textarea id="must" name="must_include_facts" defaultValue={brief.must_include_facts.join("\n")} /></div>
                </div>
                <div className="row"><Submit>Save brief</Submit></div>
              </form>
            </>
          )}
        </div>
        <div>
          <div className="card stack">
            <h3>Next: the storyboard</h3>
            <p className="small muted">Rample turns the brief into shots with a voiceover. You review each shot in Manual mode; nothing is rendered until you approve.</p>
            {brief && (
              <form action={generateStoryboardAction}>
                <input type="hidden" name="project_id" value={id} />
                <Submit className="primary block"><Icon name="sparkle" size="sm" /> Draft storyboard</Submit>
              </form>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (stage === "manual" && shown) {
    const voiceText = scenes.map((s) => s.voiceover).filter(Boolean).join(" ");
    const notLatest = latest && shown.id !== latest.id;
    body = (
      <div className="split narrow-side">
        <div>
          {awaitingPlan ? (
            <form action={approvePlanAction} className="banner warn">
              <input type="hidden" name="project_id" value={id} />
              <span className="banner-icon"><Icon name="warning" /></span>
              <div><strong>This automatic video is waiting for you.</strong><p>Check the shots below; approving starts rendering. The plan expires 3 days after it was made.</p></div>
              <Submit className="primary" confirm="Approve this plan and start rendering?">Approve the plan</Submit>
            </form>
          ) : notLatest ? (
            <div className="banner warn">
              <span className="banner-icon"><Icon name="clock" /></span>
              <div><strong>You are looking at version {shown.version}</strong><p>Only the latest version (v{latest!.version}) can be edited or approved. <Link href={back}>Open the latest version</Link></p></div>
            </div>
          ) : editable ? (
            <div className="banner blue">
              <span className="banner-icon"><Icon name="pencil" /></span>
              <div><strong>You’re editing manually</strong><p>Select a shot to edit it, or describe a change to the whole video. Approve when you’re ready and we render it.</p></div>
            </div>
          ) : (
            <div className="banner">
              <span className="banner-icon"><Icon name="info" /></span>
              <div><strong>Storyboard · version {shown.version}</strong><p>{latest && !canEdit(latest).ok ? "Editing is locked while this version renders or is in review." : "This storyboard is read-only."}</p></div>
            </div>
          )}
          {shown.validation_warnings.length > 0 && <div className="alert warn">{shown.validation_warnings.map((w) => <div key={w}>{w}</div>)}</div>}

          <div className="shots">
            {scenes.map((s) => {
              const a = assetMap.get(s.background_asset_id);
              const sceneJobs = jobs.filter((j) => j.scene_id === s.id);
              const clip = s.clip_path ? signedUrl(s.clip_path, 3600) : null;
              return (
                <div key={s.id} className={s.route_flag ? "shot attention" : "shot"}>
                  <div className="shot-head">
                    <strong>Shot {s.scene_order} <span className="dur">({Number(s.duration_s)}s)</span></strong>
                    {s.route_flag ? <span className="badge warn" title={s.route_flag.replace(/_/g, " ")}><Icon name="warning" size="sm" /> Needs review</span>
                      : sceneJobs.length > 0 ? <span className={badgeClass(s.render_status)}>{s.render_status.replace(/_/g, " ")}</span>
                      : <span className="badge accent">{ROLE_LABEL[s.role] ?? s.role}</span>}
                  </div>
                  <div className="shot-media">
                    {clip ? <video src={clip} poster={a ? thumbUrl(a.crop_path) : undefined} muted playsInline preload="none" />
                      : a && (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={thumbUrl(a.crop_path)} alt={a.subject} style={s.treatment === "end_card" ? { filter: "brightness(.7)" } : undefined} />
                      )}
                    <span className="tag">{s.treatment === "end_card" ? "End card" : ROLE_LABEL[s.role]}</span>
                    {s.on_screen_text && <div className="overlay-text">{s.on_screen_text}</div>}
                  </div>
                  <div className="shot-desc">{short(s.subject_description || s.motion_prompt || s.on_screen_text || ROLE_LABEL[s.role], 90)}</div>
                  <Link href={`/projects/${id}/shots/${s.scene_order}${notLatest ? `?v=${shown.version}` : ""}`} className="btn outline block">
                    <Icon name="pencil" size="sm" /> {editable ? `Edit shot ${s.scene_order}` : `View shot ${s.scene_order}`}
                  </Link>
                </div>
              );
            })}
          </div>

          <div className="card" style={{ marginTop: 18 }}>
            <div className="card-head"><h3>Whole voiceover</h3><span className="small muted"><Icon name="pencil" size="sm" /> {editable ? "Edit per shot, or describe a change" : "Read-only"}</span></div>
            <div className="voice-box">{voiceText || <span className="muted">No voiceover lines.</span>}</div>
            {editable && (
              <form action={reviseChatAction} style={{ marginTop: 14 }}>
                <input type="hidden" name="project_id" value={id} />
                <label htmlFor="instruction"><span className="pill-ai"><Icon name="sparkle" size="sm" /> Edit with AI</span></label>
                <div className="input-send">
                  <input id="instruction" name="instruction" type="text" placeholder="e.g. make it shorter, open on the storefront, friendlier voiceover" required />
                  <Submit className="primary"><Icon name="send" size="sm" /> Revise</Submit>
                </div>
              </form>
            )}
          </div>

          <div className="info-strip">
            <Icon name="info" size="sm" />
            {scenes.length} shots · {Number(shown.runtime_s)}s total · AI-animated · will post to Instagram Reels.
            {shown.change_note && <span className="faint">· {shown.change_note}</span>}
          </div>
        </div>

        <aside>
          <div className="card">
            <h3 className="panel-title">Before you post</h3>
            {approvable ? <ApproveGate projectId={id} version={shown.version} />
              : awaitingPlan ? <p className="small muted">Approve the plan on the left to start rendering.</p>
              : notLatest ? <p className="small muted">Only the latest version (v{latest!.version}) can be approved.</p>
              : <p className="small muted">{latest && !canEdit(latest).ok ? "This version is rendering or in review." : fv?.file_path ? "This version has already been made into a video." : "Nothing to approve right now."}{fv?.file_path && <> <Link href={back}>Back to the video</Link></>}</p>}
          </div>
          {versions.length > 0 && (
            <div className="card">
              <h3 className="panel-title">Version history</h3>
              <div className="version-list">
                {versions.map((v) => (
                  <Link key={v.id} href={v.id === latest?.id ? `${back}?view=shots` : `${back}?v=${v.version}`} className={v.id === shown.id ? "version-item current" : "version-item"}>
                    <div>
                      <div>v{v.version} · {v.change_note || (v.source === "generated" ? "Generated automatically" : v.source)}</div>
                      <div className="small">{v.state.replace(/_/g, " ")} · {fmtDate(v.created_at)}</div>
                    </div>
                    {v.id === shown.id ? <span className="badge good">Viewing</span> : v.id === latest?.id ? <span className="badge">Latest</span> : null}
                  </Link>
                ))}
              </div>
            </div>
          )}
          {briefSummary}
        </aside>
      </div>
    );
  }

  if (stage === "generating") {
    const total = scenes.length;
    const doneScenes = scenes.filter((s) => s.clip_path || s.render_status === "done").length;
    const stuck = scenes.some((s) => ["failed", "needs_review"].includes(s.render_status)) || p.status === "needs_review" || p.status === "failed";
    const assembled = Boolean(fv?.file_path && shown && fv.storyboard_version_id === shown.id);
    const qaDone = assembled || ["assembling", "complete"].includes(p.status);
    const pct = preparingAuto ? (brief ? 6 : 3) : assembled ? 100 : p.status === "assembling" ? 90 : p.status === "qa" ? 80 : Math.round(10 + (total ? (60 * doneScenes) / total : 0));
    const b = await getBusiness(businessId);
    const emailOn = Boolean(b.notify_email) && (b.notify_prefs as Record<string, boolean> | undefined)?.posted !== false;
    type StepState = "done" | "active" | "waiting" | "failed";
    const steps: { title: string; sub: string; state: StepState }[] = [
      { title: "Writing the script", sub: preparingAuto ? (brief ? "Drafting the shots and voiceover" : "Writing the brief from your prompt and photos") : "Based on your prompt and photos", state: preparingAuto ? "active" : "done" },
      { title: "Generating shots", sub: total ? `${doneScenes} of ${total} shots created` : "Waiting for the storyboard", state: preparingAuto ? "waiting" : doneScenes === total && total > 0 ? "done" : stuck ? "failed" : "active" },
      { title: "Checking the clips", sub: "Looking for visible problems before assembly", state: qaDone ? "done" : p.status === "qa" ? "active" : "waiting" },
      { title: "Recording the voiceover and rendering the video", sub: "Matching narration to each shot, 1080×1920", state: assembled ? "done" : p.status === "assembling" ? "active" : "waiting" },
      p.autopilot
        ? { title: "Posting to platforms", sub: "Instagram Reels", state: "waiting" }
        : { title: "Ready for you to post", sub: p.origin === "auto" ? "Follows your Automatic Mode setting" : "You approve and post it to Instagram Reels", state: "waiting" },
    ];
    const STATE_TEXT: Record<StepState, string> = { done: "Done", active: "In progress…", waiting: "Waiting", failed: "Needs attention" };
    body = (
      <div className="split">
        <div className="card">
          <h2 style={{ margin: "0 0 4px", fontSize: 22 }}>Generating your video</h2>
          <p className="muted small">This usually takes a few minutes. You can leave this page — we’ll notify you when it’s ready.</p>
          <div className="row spread" style={{ marginTop: 14 }}><span>Overall progress</span><strong style={{ color: "var(--accent)" }}>{pct}%</strong></div>
          <div className="progress"><span style={{ width: `${pct}%` }} /></div>
          <div className="small muted"><Icon name="clock" size="sm" /> {stuck ? "Stopped: see the message above." : "Rendering continues on the server."}</div>
          <div className="steps">
            {steps.map((s) => (
              <div key={s.title} className={`step ${s.state}`}>
                <span className="step-icon">{s.state === "done" ? <Icon name="check" size="sm" /> : s.state === "active" ? <Icon name="refresh" size="sm" /> : s.state === "failed" ? <Icon name="x" size="sm" /> : null}</span>
                <div><strong>{s.title}</strong><span className="small">{s.sub}</span></div>
                <span className="state">{STATE_TEXT[s.state]}</span>
              </div>
            ))}
          </div>
          {jobs.length > 0 && (
            <details style={{ marginTop: 18 }} open={working}>
              <summary>Shot-by-shot rendering</summary>
              <table>
                <thead><tr><th>Scene</th><th>Model</th><th>Attempt</th><th>Status</th><th>Time</th></tr></thead>
                <tbody>
                  {jobs.map((j, i) => {
                    const sc = scenes.find((s) => s.id === j.scene_id);
                    const m = registry.find((x) => x.model_id === j.model_id);
                    const elapsed = j.submitted_at ? Math.round(((j.finished_at ? new Date(j.finished_at).getTime() : Date.now()) - new Date(j.submitted_at).getTime()) / 1000) : 0;
                    const left = m && j.status === "submitted" ? Math.max(0, m.latency_s - elapsed) : null;
                    return (
                      <tr key={i}>
                        <td>{sc?.scene_order ?? "?"}</td>
                        <td>{modelName(j.model_id)}</td>
                        <td>{j.attempt_number}</td>
                        <td><span className={badgeClass(j.status)}>{j.status}</span>{j.failure_kind ? ` (${j.failure_kind})` : ""}</td>
                        <td className="small">{j.submitted_at ? `${Math.floor(elapsed / 60)}m ${elapsed % 60}s` : "queued"}{left !== null ? ` · about ${Math.ceil(left / 60)} min left` : ""}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </details>
          )}
        </div>
        <aside>
          {summaryCard}
          <div className="card toggle-row" style={{ padding: "16px 20px" }}>
            <div>
              <strong>Email me when it’s done</strong>
              <div className="small muted">{emailOn ? `Sent to ${b.notify_email}` : "Add an alert email on Marketing to get one"} · <Link href="/marketing#alerts">Change</Link></div>
            </div>
            <span className={emailOn ? "switch on" : "switch"} role="img" aria-label={emailOn ? "On" : "Off"} />
          </div>
          <div className="row">
            <Link href="/drafts" className="btn outline lg">Run in background</Link>
            {deleteForm("Cancel video", "danger lg")}
          </div>
          {latest && <p className="small" style={{ marginTop: 14 }}><Link href={`${back}?view=shots`}>View the shots</Link></p>}
        </aside>
      </div>
    );
  }

  if (stage === "ready" && fv) {
    body = (
      <>
        <div className="split narrow-side">
          <div>
            <div className="player">
              <video src={signedUrl(fv.file_path, 3600) ?? undefined} poster={signedUrl(fv.poster_path, 3600) ?? undefined} controls playsInline preload="metadata" style={{ maxWidth: 420, margin: "0 auto", aspectRatio: "9 / 16" }} />
              <div className="player-foot">
                <strong>{p.title}</strong>
                <span className="small muted">{runtime ? `${Math.round(runtime)}s` : ""} · 1080×1920 · {scenes.length} shots</span>
              </div>
              <div className="row small" style={{ marginTop: 10 }}>
                <span className={badgeClass(fv.technical_check_status)}>technical check {fv.technical_check_status.replace(/_/g, " ")}</span>
                <span className={badgeClass(fv.publish_state)}>{STATUS_LABEL[fv.publish_state]}</span>
                {fv.review_status === "pending" && <span className="badge warn">Waiting in the Review tab</span>}
              </div>
            </div>
            {videoAlerts}
          </div>
          <aside>
            <h3 className="panel-title">What would you like to do?</h3>
            <div className="choice">
              <div className="choice-head"><span className="radio" /> Approve &amp; post</div>
              {canPostManual ? (
                <>
                  <p>Looks good. We’ll post it to Instagram Reels with the AI-generated label.</p>
                  <form action={postManualAction} className="stack">
                    <input type="hidden" name="final_video_id" value={fv.id} />
                    <input type="hidden" name="back" value={back} />
                    {fv.voice_status === "failed" && !fv.voice_confirmed_by && <label className="small"><input type="checkbox" name="confirm_no_voice" /> Post it without a voiceover</label>}
                    <Submit className="primary block" confirm={fv.voice_status === "failed" ? "This video has no voiceover. Post it to Instagram anyway, with the AI-generated label?" : "Post this video to your Instagram account with the AI-generated label?"}>
                      <Icon name="check" size="sm" /> Approve &amp; post
                    </Submit>
                  </form>
                </>
              ) : approvalInChoice ? (
                <>
                  <p>This automatic video is waiting for your thumbs up before it posts.</p>
                  {feedbackForm}
                </>
              ) : (
                <p>{fv.publish_state === "approved" ? "Approved. It is queued to post on Instagram Reels." : p.origin === "auto" ? "This scheduled video follows your Automatic Mode setting." : "This video cannot be posted yet; see the messages on the left."}</p>
              )}
            </div>
            <div className="choice">
              <div className="choice-head"><span className="radio" /> Edit</div>
              {editable ? (
                <>
                  <p>Open manual mode to change shots, the voiceover and fine-tune each shot first. Approving the edit makes a new video.</p>
                  <Link href={`${back}?view=shots`} className="btn outline block"><Icon name="pencil" size="sm" /> Edit</Link>
                </>
              ) : <p style={{ marginBottom: 0 }}>{p.origin === "auto" ? "Scheduled videos are not edited here. Rate it below and ask for a redo instead." : "Editing is locked right now."}</p>}
            </div>
            <div className="row" style={{ marginTop: 16 }}>
              {downloadForm}
              <Link href={`${back}?view=results`} className="btn ghost">Results</Link>
            </div>
          </aside>
        </div>

        <h2>Finishing touches</h2>
        <div className="two">
          <div>
            {fv.publish_state !== "posted" && technicalOk ? (
              <form action={captionAction} className="card stack">
                <input type="hidden" name="final_video_id" value={fv.id} />
                <input type="hidden" name="back" value={back} />
                <label htmlFor="caption">Caption</label>
                <textarea id="caption" name="caption" defaultValue={fv.caption} maxLength={2200} />
                <label htmlFor="hashtags">Hashtags</label>
                <input id="hashtags" name="hashtags" type="text" defaultValue={fv.hashtags.join(" ")} />
                <Submit>Save caption</Submit>
              </form>
            ) : (
              <div className="card small"><strong>Caption</strong><p>{fv.caption}</p><p className="muted">{fv.hashtags.join(" ")}</p></div>
            )}
            {fv.publish_state !== "posted" && (
              <form action={regenerateCaptionAction} className="card stack small">
                <input type="hidden" name="project_id" value={id} />
                <strong>Regenerate caption</strong>
                <input name="instruction" type="text" maxLength={200} placeholder="Optional: shorter, more playful, mention the weekend" />
                <Submit><Icon name="sparkle" size="sm" /> Write a new caption</Submit>
              </form>
            )}
          </div>
          <div>
            {!approvalInChoice && feedbackForm}
            {feedbackCard}
            {changeable && (
              <form action={restyleAction} className="card stack small">
                <input type="hidden" name="project_id" value={id} />
                <strong>Restyle the text</strong>
                <span className="muted">Re-assembles from the clips you already have: no new renders and no extra voice cost.</span>
                <div className="row">
                  <select name="text_mode" defaultValue={usedStyle?.text_mode ?? "details_only"} aria-label="Text mode">
                    <option value="details_only">Business details only</option>
                    <option value="captions">Subtitles</option>
                  </select>
                  <select name="preset" defaultValue={usedStyle?.preset ?? ""} aria-label="Style">
                    <option value="">Default style</option>
                    {PRESETS.map((x) => <option key={x} value={x}>{x.replace(/_/g, " ")}</option>)}
                  </select>
                  <Submit>Re-assemble</Submit>
                </div>
              </form>
            )}
            {checksDetails}
          </div>
        </div>
      </>
    );
  }

  if (stage === "posting" && fv && publishJob) {
    const failed = publishJob.status === "failed";
    const scheduled = publishJob.status === "queued" && publishJob.next_attempt_at && new Date(publishJob.next_attempt_at).getTime() > Date.now() + 60_000;
    body = (
      <div className="split">
        <div className="card">
          {failed ? (
            <div className="banner warn">
              <span className="banner-icon"><Icon name="warning" /></span>
              <div><strong>Posted to 0 of 1 platforms</strong><p>Instagram Reels needs your attention.</p></div>
            </div>
          ) : (
            <div className="banner blue">
              <span className="banner-icon"><Icon name="send" /></span>
              <div><strong>{scheduled ? "Scheduled to post" : "Posting your video"}</strong><p>{scheduled ? `It will post to Instagram Reels at ${fmtDate(publishJob.next_attempt_at)}.` : "Sending it to Instagram Reels. This page updates on its own."}</p></div>
            </div>
          )}
          <div className={failed ? "platform failed" : "platform"}>
            <div className="platform-head">
              <span className="platform-name"><span className="pip ig" /> Instagram Reels</span>
              <span className="row">
                <span className={badgeClass(publishJob.status === "queued" || publishJob.status === "publishing" ? "pending" : publishJob.status)}>{failed ? <Icon name="x" size="sm" /> : null}{scheduled ? "Scheduled" : JOB_LABEL[publishJob.status] ?? publishJob.status}</span>
                {publishJob.permalink && <a href={publishJob.permalink} target="_blank" rel="noreferrer" className="link-out">View post <Icon name="external" size="sm" /></a>}
              </span>
            </div>
            {failed && (
              <>
                <div className="platform-error"><Icon name="warning" size="sm" /><span>{publishJob.error ?? "Instagram did not accept the post."} Reconnect your account if your login expired, then retry. Retrying does not render anything new.</span></div>
                <div className="row" style={{ marginTop: 14 }}>
                  <a className="btn primary" href="/api/instagram/connect"><Icon name="link" size="sm" /> Reconnect Instagram</a>
                  <form action={retryPostAction}>
                    <input type="hidden" name="final_video_id" value={fv.id} />
                    <input type="hidden" name="back" value={back} />
                    <Submit className="outline"><Icon name="refresh" size="sm" /> Retry</Submit>
                  </form>
                </div>
              </>
            )}
            {!failed && publishJob.error && <p className="small muted" style={{ marginTop: 10 }}>Last attempt: {publishJob.error}</p>}
          </div>
          {fv.held_reason && <div className="alert warn">{fv.held_reason}</div>}
          <div className="row" style={{ justifyContent: "flex-end", marginTop: 20 }}>
            <Link href={`${back}?view=results`} className="btn primary"><Icon name="arrowRight" size="sm" /> Go to results</Link>
          </div>
        </div>
        <aside>{summaryCard}</aside>
      </div>
    );
  }

  if (stage === "posted" && fv) {
    const live = isPosted;
    const publishedAt = publishJob?.published_at ?? null;
    body = (
      <>
        {live ? (
          <div className="banner good">
            <span className="banner-icon"><Icon name="check" /></span>
            <div><strong>Your post has been made</strong><p>Published to Instagram Reels{publishedAt ? ` · ${fmtDate(publishedAt)}` : ""}</p></div>
            <span className="chip"><span className="pip ig" /> Instagram Reels <span className="badge good">Live</span></span>
          </div>
        ) : (
          <div className="banner warn">
            <span className="banner-icon"><Icon name="clock" /></span>
            <div><strong>Not posted yet</strong><p>{publishJob ? `Instagram Reels: ${JOB_LABEL[publishJob.status] ?? publishJob.status}.` : "This video has not been sent to Instagram Reels."} <Link href={back}>Back to the video</Link></p></div>
          </div>
        )}
        <div className="stats">
          <div className="stat"><div className="k">Platforms live</div><div className="v">{live ? 1 : 0}</div></div>
          <div className="stat"><div className="k">Length</div><div className="v">{runtime ? clock(runtime) : "—"}</div></div>
          <div className="stat"><div className="k">Shots</div><div className="v">{scenes.length}</div></div>
          <div className="stat" title={`Video renders ${fmtUsd(cost.video)} + Rample ${fmtUsd(cost.claude)} + voice ${fmtUsd(cost.voice)}`}><div className="k">API cost</div><div className="v">{fmtUsd(cost.total)}</div></div>
          <div className="stat"><div className="k">Your rating</div><div className="v">{feedback ? (feedback.stars ? `${feedback.stars}★` : feedback.thumb === "up" ? "👍" : "👎") : "—"}</div></div>
        </div>
        <div className="split wide-side">
          <div className="card">
            <div className="video-card">
              <div className="poster">
                {fv.poster_path && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={thumbUrl(fv.poster_path)} alt="" />
                )}
                {runtime > 0 && <span className="len">{clock(runtime)}</span>}
              </div>
              <div>
                <h3>{p.title}</h3>
                <div className="kv">
                  <div><span className="k">Published</span><span className="v">{publishedAt ? fmtDate(publishedAt) : "—"}</span></div>
                  <div><span className="k">Length</span><span className="v">{runtime ? clock(runtime) : "—"}</span></div>
                  <div><span className="k">Quality</span><span className="v">1080×1920</span></div>
                  <div><span className="k">Mode</span><span className="v">{modeLabel}</span></div>
                  <div><span className="k">Platforms</span><span className="v">{live ? 1 : 0}</span></div>
                </div>
                <div className="row">
                  {publishJob?.permalink && <a href={publishJob.permalink} target="_blank" rel="noreferrer" className="btn outline sm"><Icon name="external" size="sm" /> View post</a>}
                  {downloadForm}
                </div>
              </div>
            </div>
          </div>
          <div className="card small">
            <h3>Caption</h3>
            <p>{fv.caption}</p>
            <p className="muted">{fv.hashtags.join(" ")}</p>
          </div>
        </div>

        <div className="card">
          <div className="card-head"><h3>Performance by platform</h3></div>
          <table>
            <thead><tr><th>Platform</th><th>Status</th><th>Published</th><th>Post</th></tr></thead>
            <tbody>
              <tr>
                <td><span className="platform-name"><span className="pip ig" /> Instagram Reels</span></td>
                <td>{live ? <span className="badge good"><span className="pip" /> Live</span> : <span className={badgeClass(publishJob?.status ?? "not_posted")}>{publishJob ? JOB_LABEL[publishJob.status] ?? publishJob.status : "Not posted"}</span>}</td>
                <td className="small">{publishedAt ? fmtDate(publishedAt) : "—"}</td>
                <td>{publishJob?.permalink ? <a href={publishJob.permalink} target="_blank" rel="noreferrer" className="link-out">View post <Icon name="external" size="sm" /></a> : <span className="muted">—</span>}</td>
              </tr>
            </tbody>
          </table>
          <p className="small muted" style={{ marginTop: 12 }}>Views, likes and comments are not synced from Instagram yet; open the post to see them.</p>
        </div>

        <div className="two">
          <div>{feedbackForm}{feedbackCard}</div>
          <div>{videoAlerts}{checksDetails}</div>
        </div>
      </>
    );
  }

  return (
    <Page
      section="studio"
      active={isPosted ? "posted" : "draft"}
      crumbs={["Content Studio", { label: isPosted ? "Posted" : "Draft", href: isPosted ? "/posted" : "/drafts" }, p.title]}
      title={TITLES[stage]}
      actions={actions}
    >
      <AutoRefresh active={working || preparing || (stage === "posting" && publishJob?.status !== "failed")} />
      <Flash searchParams={sp} />
      <div className="row small" style={{ marginBottom: 14 }}>
        <strong>{p.title}</strong>
        <span className={badgeClass(p.status)}>{STATUS_LABEL[p.status] ?? p.status}</span>
        <span className="badge">{modeLabel}</span>
        {p.original_prompt && stage !== "generating" && <span className="muted">“{p.original_prompt}”</span>}
      </div>
      {why && <p className="small"><strong>Why this idea:</strong> {why}.</p>}
      {p.failure_reason && <div className="alert error">{p.failure_reason}</div>}
      {(prepFailed || prepStalled) && (
        <div className="row" style={{ marginBottom: 14 }}>
          {prepStalled && <span className="small muted">This is taking longer than expected.</span>}
          <form action={retryPrepareAction}>
            <input type="hidden" name="project_id" value={id} />
            <Submit className="primary sm">Try again</Submit>
          </form>
          {p.autopilot && brief && (
            <form action={continueManuallyAction}>
              <input type="hidden" name="project_id" value={id} />
              <Submit className="outline sm">Continue manually</Submit>
            </form>
          )}
        </div>
      )}
      {p.status === "needs_review" && (
        <div className="alert error" role="alert">
          <strong>This video has a problem and is stopped.</strong> <a href="/staff/review">Open the Review tab</a> to see what went wrong and fix it.
        </div>
      )}
      {p.status === "qa" && stage !== "generating" && <div className="alert ok">Every clip is rendered. Rample is checking them for visible problems before assembling the video.</div>}
      {body}
    </Page>
  );
}
