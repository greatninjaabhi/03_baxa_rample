import Link from "next/link";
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
import { badgeClass, fmtDate, STATUS_LABEL, thumbUrl } from "@/lib/server/views";
import { ProgressBar, Spinner, UpdatingNotice } from "@/components/Progress";
import { Form } from "@/components/Form";
import { AskRample } from "@/components/AskRample";
import { editorContext, type PendingEdit } from "@/lib/server/pipeline/editor";

// Approving runs the render driver after the response (see approveAction), within this limit.
export const maxDuration = 300;

const ROLE_LABEL: Record<string, string> = { hook: "Opening", showcase: "Showcase", proof: "Proof", cta: "Call to action" };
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
  const qaChecks = shown ? await q<{ scene_id: string; fidelity: number; issues: string[]; verdict: string; notes: string }>("SELECT * FROM visual_checks WHERE storyboard_version_id = $1 ORDER BY created_at DESC", [shown.id]) : [];
  const changeable = fv && fv.file_path && fv.publish_state !== "posted" && scenes.every((s) => s.clip_path);
  const brief = p.improved_brief;
  const back = `/projects/${id}`;
  const technicalOk = fv ? ["passed", "person_approved"].includes(fv.technical_check_status) : false;
  const canPostManual = fv && (p.origin !== "auto" || fv.publish_state === "held") && fv.publish_state !== "posted" && (technicalOk || fv.voice_status === "failed");
  const modeLabel = p.origin === "auto" ? "Auto-posting" : p.autopilot ? (p.autopilot_post === false ? "Made for you to check" : "Made and posted for you") : p.origin === "suggested" ? "From an idea" : "You checked the plan";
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
    brief: "Planning your video",
    manual: "Check the plan",
    generating: "Making your video",
    ready: "Your video is ready",
    posting: "Posting your video",
    posted: fv?.publish_state === "posted" ? "Posted" : "Results",
  };
  const isPosted = fv?.publish_state === "posted";
  const deleteForm = (label = "Delete", cls = "danger sm") => (
    <Form action="deleteProjectAction">
      <input type="hidden" name="project_id" value={id} />
      <Submit className={cls} confirm="Delete this whole project? In-flight renders are cancelled where the provider allows it.">{label}</Submit>
    </Form>
  );
  const actions =
    stage === "manual" || stage === "brief" ? deleteForm()
    : stage === "ready" ? <Link href={`${back}/editor`} className="btn outline"><Icon name="pencil" size="sm" /> Advanced editor</Link>
    : stage === "posted" || stage === "posting" ? <><Link href={`${back}/editor`} className="btn ghost">Advanced editor</Link><Link href="/create" className="btn primary"><Icon name="plus" size="sm" /> New video</Link></>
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
        <div><span className="k">Scenes</span><span className="v">{scenes.length || "—"}</span></div>
        <div><span className="k">Posts to</span><span className="v">Instagram Reels</span></div>
        <div><span className="k">How</span><span className="v">{modeLabel}</span></div>
      </div>
    </div>
  );

  const videoAlerts = fv && (
    <>
      {fv.held_reason && <div className="alert warn">{fv.publish_state === "held" || fv.publish_state === "awaiting_approval" ? "Held: " : ""}{fv.held_reason}</div>}
      {fv.voice_status === "failed" && (
        <Form action="retryVoiceAction" className="alert error stack">
          <input type="hidden" name="project_id" value={id} />
          <span><strong>The voiceover could not be generated.</strong> {fv.voice_detail}</span>
          {changeable && <div><Submit>Retry voiceover</Submit></div>}
        </Form>
      )}
      {fv.voice_status === "builtin" && <div className="small alert warn">This video uses the basic built-in voice. {changeable && <span>Connect ElevenLabs, then <Form action="retryVoiceAction" className="inline"><input type="hidden" name="project_id" value={id} /><button type="submit" className="ghost sm">retry the voiceover</button></Form>.</span>}</div>}
      {fv.qa_verdict && !["skipped", "pass"].includes(fv.qa_verdict) && (
        <div className="alert warn small">Rample’s check spotted something that may look off: {fv.qa_detail} Watch the video before posting.</div>
      )}
      {fv.publish_state === "awaiting_approval" && fv.expires_at && <p className="small muted">Expires {fmtDate(fv.expires_at)} if not approved.</p>}
      {fv.technical_check_status === "failed" && <div className="alert warn">Something went wrong when the video was put together, and it can’t be posted yet. The Rample team has been told.</div>}
    </>
  );

  const feedbackForm = fv && !feedback && technicalOk && (
    <Form action="feedbackAction" className="card stack">
      <input type="hidden" name="final_video_id" value={fv.id} />
      <input type="hidden" name="back" value={back} />
      <strong style={{ fontSize: 18 }}>{fv.publish_state === "awaiting_approval" ? "Should this video be posted?" : "Did Rample get it right?"}</strong>
      <div className="pills">
        <label><input type="radio" name="thumb" value="up" required /> 👍 {fv.publish_state === "awaiting_approval" ? "Yes, post it" : "Yes"}</label>
        <label><input type="radio" name="thumb" value="down" /> 👎 {fv.publish_state === "awaiting_approval" ? "No, don’t post it" : "Not really"}</label>
      </div>
      <details>
        <summary className="small" style={{ cursor: "pointer" }}>Add a star rating or a note (a note is needed for 👎)</summary>
        <div className="stack" style={{ marginTop: 10 }}>
          <div className="pills">{[1, 2, 3, 4, 5].map((n) => <label key={n}><input type="radio" name="stars" value={n} />{"★".repeat(n)}</label>)}</div>
          <textarea name="reason" placeholder="What was wrong with it, or what did you like?" aria-label="Note" />
          {p.origin === "auto" && <label className="row" style={{ fontWeight: 400 }}><input type="checkbox" name="redo" /> Make a new one instead</label>}
        </div>
      </details>
      <div><Submit className="primary">Send</Submit></div>
    </Form>
  );
  const feedbackCard = feedback && (
    <div className="card small">
      <strong>What you said</strong>
      <p>{feedback.thumb === "up" ? "👍 Thumbs up" : "👎 Thumbs down"}{feedback.stars ? ` · ${"★".repeat(feedback.stars)}${"☆".repeat(5 - feedback.stars)}` : ""}</p>
      {feedback.reason && <p className="muted">{feedback.reason}</p>}
    </div>
  );
  const approvalInChoice = fv && p.origin === "auto" && fv.publish_state === "awaiting_approval" && !feedback && technicalOk;

  const checksDetails = (
    <>
      {qaChecks.length > 0 && (
        <details className="card small">
          <summary>Rample’s check of each scene</summary>
          <ul>{qaChecks.map((c, i) => <li key={i}>Scene {scenes.find((x) => x.id === c.scene_id)?.scene_order ?? "?"}: {c.verdict}, fidelity {c.fidelity}/5{c.issues.length ? ` (${c.issues.join(", ").replace(/_/g, " ")})` : ""}. {c.notes}</li>)}</ul>
        </details>
      )}
      {checks.length > 0 && (
        <details className="card small">
          <summary>Every check before posting</summary>
          <ul>{checks.map((c, i) => <li key={i}>{c.passed ? "✓" : "✗"} {c.check_name.replace(/_/g, " ")}: {c.detail}</li>)}</ul>
        </details>
      )}
    </>
  );

  const downloadForm = fv && fv.file_path && (
    <Form action="exportAction"><input type="hidden" name="final_video_id" value={fv.id} /><Submit><Icon name="download" size="sm" /> Download</Submit></Form>
  );

  const briefSummary = brief && (
    <details className="card">
      <summary><strong>The plan in short</strong></summary>
      <dl className="small">
        <dt><strong>Goal</strong></dt><dd>{brief.goal}</dd>
        <dt><strong>Offer</strong></dt><dd>{brief.offer ?? "None"}</dd>
        <dt><strong>Audience · tone</strong></dt><dd>{brief.audience} · {brief.tone}</dd>
        <dt><strong>How it opens</strong></dt><dd>{brief.hook_idea}</dd>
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
          <div className="card-head"><h3>The plan in short</h3><span className="badge accent">Step 1 of 2</span></div>
          {!brief && !p.failure_reason && <p className="muted">Rample is writing a short plan for this video. This page updates by itself, and you can keep using the app meanwhile.</p>}
          {brief && (
            <>
              {p.brief_warnings.length > 0 && <div className="alert warn">{p.brief_warnings.map((w) => <div key={w}>{w}</div>)}</div>}
              {p.clarifying_question && (
                <Form action="answerQuestionAction" className="card stack">
                  <input type="hidden" name="project_id" value={id} />
                  <label htmlFor="answer">One question: {p.clarifying_question}</label>
                  <input id="answer" name="answer" type="text" placeholder="Your answer (leave blank to skip)" />
                  <Submit>Answer</Submit>
                </Form>
              )}
              <Form action="editBriefAction" className="stack">
                <input type="hidden" name="project_id" value={id} />
                <div className="two">
                  <div><label htmlFor="goal">Goal</label><input id="goal" name="goal" type="text" defaultValue={brief.goal} /></div>
                  <div><label htmlFor="offer">Offer (leave blank if none)</label><input id="offer" name="offer" type="text" defaultValue={brief.offer ?? ""} /></div>
                  <div><label htmlFor="audience">Audience</label><input id="audience" name="audience" type="text" defaultValue={brief.audience} /></div>
                  <div><label htmlFor="tone">Tone</label><input id="tone" name="tone" type="text" defaultValue={brief.tone} /></div>
                  <div><label htmlFor="hook_idea">How it opens</label><input id="hook_idea" name="hook_idea" type="text" defaultValue={brief.hook_idea} /></div>
                  <div><label htmlFor="call_to_action">Call to action</label><input id="call_to_action" name="call_to_action" type="text" defaultValue={brief.call_to_action} /></div>
                  <div><label htmlFor="target_length_s">Length in seconds (10 to 15)</label><input id="target_length_s" name="target_length_s" type="number" min={10} max={15} defaultValue={brief.target_length_s} /></div>
                  <div><label htmlFor="must">Facts it must say (one per line)</label><textarea id="must" name="must_include_facts" defaultValue={brief.must_include_facts.join("\n")} /></div>
                </div>
                <div className="row"><Submit>Save</Submit></div>
              </Form>
            </>
          )}
        </div>
        <div>
          <div className="card stack">
            <h3>Next: the scenes</h3>
            <p className="small muted">Rample turns this into scenes with a voiceover. You check each one; nothing is made until you approve.</p>
            {brief && (
              <Form action="generateStoryboardAction">
                <input type="hidden" name="project_id" value={id} />
                <Submit className="primary block"><Icon name="sparkle" size="sm" /> Write the scenes</Submit>
              </Form>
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
            <Form action="approvePlanAction" className="banner warn">
              <input type="hidden" name="project_id" value={id} />
              <span className="banner-icon"><Icon name="warning" /></span>
              <div><strong>This auto-posting video is waiting for you.</strong><p>Check the scenes below; approving starts making the video. The plan expires 3 days after it was made.</p></div>
              <Submit className="primary" confirm="Approve this plan and start making the video?">Approve the plan</Submit>
            </Form>
          ) : notLatest ? (
            <div className="banner warn">
              <span className="banner-icon"><Icon name="clock" /></span>
              <div><strong>You are looking at version {shown.version}</strong><p>Only the latest version (v{latest!.version}) can be edited or approved. <Link href={back}>Open the latest version</Link></p></div>
            </div>
          ) : editable ? (
            <div className="banner blue">
              <span className="banner-icon"><Icon name="pencil" /></span>
              <div><strong>Check the plan</strong><p>Open a scene to change it, or describe a change to the whole video below. Approve when you’re happy and Rample makes it.</p></div>
            </div>
          ) : (
            <div className="banner">
              <span className="banner-icon"><Icon name="info" /></span>
              <div><strong>Plan · version {shown.version}</strong><p>{latest && !canEdit(latest).ok ? "Changes are locked while this version is being made or checked." : "This plan can no longer be changed."}</p></div>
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
                    <strong>Scene {s.scene_order} <span className="dur">({Number(s.duration_s)}s)</span></strong>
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
                    <Icon name="pencil" size="sm" /> {editable ? `Change scene ${s.scene_order}` : `See scene ${s.scene_order}`}
                  </Link>
                </div>
              );
            })}
          </div>

          <div className="card" style={{ marginTop: 18 }}>
            <div className="card-head"><h3>Whole voiceover</h3><span className="small muted"><Icon name="pencil" size="sm" /> {editable ? "Change it per scene, or describe a change" : "Can’t be changed now"}</span></div>
            <div className="voice-box">{voiceText || <span className="muted">No voiceover lines.</span>}</div>
            {editable && (
              <Form action="reviseChatAction" style={{ marginTop: 14 }}>
                <input type="hidden" name="project_id" value={id} />
                <label htmlFor="instruction"><span className="pill-ai"><Icon name="sparkle" size="sm" /> Change it with AI</span></label>
                <div className="input-send">
                  <input id="instruction" name="instruction" type="text" placeholder="e.g. make it shorter, open on the storefront, friendlier voiceover" required />
                  <Submit className="primary"><Icon name="send" size="sm" /> Revise</Submit>
                </div>
              </Form>
            )}
          </div>

          <div className="info-strip">
            <Icon name="info" size="sm" />
            {scenes.length} scenes · {Number(shown.runtime_s)}s long · made with AI from your photos · for Instagram Reels.
            {shown.change_note && <span className="faint">· {shown.change_note}</span>}
          </div>
        </div>

        <aside>
          <div className="card">
            <h3 className="panel-title">Happy with the plan?</h3>
            {approvable ? <ApproveGate projectId={id} version={shown.version} />
              : awaitingPlan ? <p className="small muted">Approve the plan on the left to start rendering.</p>
              : notLatest ? <p className="small muted">Only the latest version (v{latest!.version}) can be approved.</p>
              : <p className="small muted">{latest && !canEdit(latest).ok ? "This version is being made or checked." : fv?.file_path ? "This version has already been made into a video." : "Nothing to approve right now."}{fv?.file_path && <> <Link href={back}>Back to the video</Link></>}</p>}
          </div>
          {versions.length > 0 && (
            <div className="card">
              <h3 className="panel-title">Earlier versions</h3>
              <div className="version-list">
                {versions.map((v) => (
                  <Link key={v.id} href={v.id === latest?.id ? `${back}?view=shots` : `${back}?v=${v.version}`} className={v.id === shown.id ? "version-item current" : "version-item"}>
                    <div>
                      <div>v{v.version} · {v.change_note || (v.source === "generated" ? "First draft" : v.source === "editor" ? "Your change" : v.source)}</div>
                      <div className="small">{fmtDate(v.created_at)}</div>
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
    // During an update the old video still matches this version, so it only counts as done once the work stops.
    const assembled = Boolean(fv?.file_path && shown && fv.storyboard_version_id === shown.id) && !working;
    const qaDone = assembled || ["assembling", "complete"].includes(p.status);
    const pct = preparingAuto ? (brief ? 6 : 3) : assembled ? 100 : p.status === "assembling" ? 90 : p.status === "qa" ? 80 : Math.round(10 + (total ? (60 * doneScenes) / total : 0));
    const b = await getBusiness(businessId);
    const emailOn = Boolean(b.notify_email) && (b.notify_prefs as Record<string, boolean> | undefined)?.posted !== false;
    type StepState = "done" | "active" | "waiting" | "failed";
    const steps: { title: string; sub: string; state: StepState }[] = [
      { title: "Writing the plan", sub: preparingAuto ? (brief ? "Choosing the scenes and the words" : "Reading your request and your photos") : "From your request and your photos", state: preparingAuto ? "active" : "done" },
      { title: "Bringing your photos to life", sub: total ? `${doneScenes} of ${total} scenes done` : "Waiting for the plan", state: preparingAuto ? "waiting" : doneScenes === total && total > 0 ? "done" : stuck ? "failed" : "active" },
      { title: "Checking each scene", sub: "Looking for anything that looks wrong", state: qaDone ? "done" : p.status === "qa" ? "active" : "waiting" },
      { title: "Adding the voice, music and words", sub: "Putting the finished video together", state: assembled ? "done" : p.status === "assembling" ? "active" : "waiting" },
      p.autopilot && p.autopilot_post !== false
        ? { title: "Posting to Instagram", sub: "Instagram Reels", state: "waiting" }
        : { title: "Ready for you to watch", sub: p.origin === "auto" ? "Follows your auto-posting setting" : "You watch it and post it with one tap", state: "waiting" },
    ];
    const STATE_TEXT: Record<StepState, string> = { done: "Done", active: "In progress…", waiting: "Waiting", failed: "Needs attention" };
    // A video that already exists and is being changed after an edit.
    const updatingExisting = Boolean(fv?.file_path) && working && !stuck;
    body = (
      <div className="split">
        <div className="card">
          {updatingExisting && <UpdatingNotice><p>You can still leave this page and come back; the update keeps going.</p></UpdatingNotice>}
          <h2 style={{ margin: "0 0 4px", fontSize: 24 }} className="inline-wait">{!stuck && <Spinner size={22} />}{updatingExisting ? "Your changes are being made" : "Making your video"}</h2>
          <p className="muted small">This usually takes a few minutes. You can leave this page; it shows up under My videos when it’s ready.</p>
          <div className="row spread" style={{ marginTop: 14 }}><span>Overall progress</span><strong style={{ color: "var(--accent)" }}>{pct}%</strong></div>
          <ProgressBar value={pct} label="Overall progress" />
          <div className="small muted"><Icon name="clock" size="sm" /> {stuck ? "Stopped: see the message above." : "It keeps going even if you close this page."}</div>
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
            <details style={{ marginTop: 18 }}>
              <summary>Details for each scene</summary>
              <table>
                <thead><tr><th>Scene</th><th>Made with</th><th>Try</th><th>Status</th><th>Time</th></tr></thead>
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
              <div className="small muted">{emailOn ? `Sent to ${b.notify_email}` : "Add your email to get one"} · <Link href="/marketing#alerts">Change</Link></div>
            </div>
            <span className={emailOn ? "switch on" : "switch"} role="img" aria-label={emailOn ? "On" : "Off"} />
          </div>
          <div className="row">
            <Link href="/dashboard" className="btn outline lg">Back to Home</Link>
            {deleteForm("Cancel video", "danger lg")}
          </div>
          {latest && <p className="small" style={{ marginTop: 14 }}><Link href={`${back}?view=shots`}>See the scenes</Link></p>}
        </aside>
      </div>
    );
  }

  if (stage === "ready" && fv) {
    const ctx = await editorContext(id, businessId).catch(() => null);
    const pending = p.pending_edit as unknown as PendingEdit | null;
    const lockedText = ctx?.locked ?? (changeable ? null : "This video can’t be changed right now.");
    body = (
      <div className="ready">
        <div>
          <video src={signedUrl(fv.file_path, 3600) ?? undefined} poster={signedUrl(fv.poster_path, 3600) ?? undefined} controls playsInline preload="metadata" />
          <p className="small muted" style={{ textAlign: "center", margin: "10px 0 0" }}>{runtime ? `${Math.round(runtime)} seconds` : ""} · {scenes.length} scenes{fv.review_status === "pending" ? " · being checked by the Rample team" : ""}</p>
        </div>
        <div>
          {videoAlerts}
          <section className="card stack">
            {canPostManual ? (
              <Form action="postManualAction" className="stack">
                <input type="hidden" name="final_video_id" value={fv.id} />
                <input type="hidden" name="back" value={back} />
                {fv.voice_status === "failed" && !fv.voice_confirmed_by && <label className="small"><input type="checkbox" name="confirm_no_voice" /> Post it without a voiceover</label>}
                <Submit className="primary xl block" confirm={fv.voice_status === "failed" ? "This video has no voiceover. Post it to Instagram anyway, with the AI-generated label?" : "Post this video to your Instagram now, with the AI-generated label?"}>
                  <Icon name="check" size="sm" /> Post to Instagram
                </Submit>
                <p className="small muted" style={{ textAlign: "center", margin: 0 }}>Posts to Instagram Reels with the AI-generated label.</p>
              </Form>
            ) : approvalInChoice ? (
              <p style={{ margin: 0 }}>This auto-posting video is waiting for your OK. Answer below to post it or not.</p>
            ) : (
              <p style={{ margin: 0 }}>{fv.publish_state === "approved" ? "Approved. It will post to Instagram Reels shortly." : p.origin === "auto" ? "This auto-posting video follows your auto-posting setting." : "This video can’t be posted yet; see the message above."}</p>
            )}
            <div className="row" style={{ justifyContent: "center" }}>{downloadForm}</div>
          </section>
          {approvalInChoice && feedbackForm}

          {lockedText ? (
            <div className="card"><h3>Want to change something?</h3><p className="muted" style={{ margin: 0 }}>{lockedText}</p></div>
          ) : (
            <AskRample simple projectId={id} pending={pending} off={false} back={back} />
          )}
          {!lockedText && (
            <div className="row" style={{ margin: "-4px 0 14px" }}>
              <Link href={`${back}/editor#text`} className="btn lg"><Icon name="pencil" size="sm" /> Change how the words look</Link>
              <Link href={`${back}/editor#voiceover`} className="btn lg">🎙 Change the voice</Link>
              <Link href={`${back}/editor#music`} className="btn lg">♪ Change the music</Link>
            </div>
          )}
          <p className="small" style={{ margin: "0 0 18px" }}>
            Want full control? The <Link href={`${back}/editor`}>Advanced editor</Link> lets you change every scene, the voice and its mood, the voiceover line by line, the text style and the music, or redo or replace one scene.
          </p>

          <section className="card">
            {fv.publish_state !== "posted" && technicalOk ? (
              <>
                <div className="row spread"><h3 style={{ margin: 0 }}>Instagram caption</h3></div>
                <p style={{ margin: "8px 0 0" }}>{fv.caption} <span className="muted">{fv.hashtags.join(" ")}</span></p>
                <details style={{ marginTop: 10 }}>
                  <summary className="small" style={{ cursor: "pointer" }}>Change the caption</summary>
                  <Form action="captionAction" className="stack" style={{ marginTop: 10 }}>
                    <input type="hidden" name="final_video_id" value={fv.id} />
                    <input type="hidden" name="back" value={back} />
                    <label htmlFor="caption">Caption</label>
                    <textarea id="caption" name="caption" defaultValue={fv.caption} maxLength={2200} />
                    <label htmlFor="hashtags">Hashtags</label>
                    <input id="hashtags" name="hashtags" type="text" defaultValue={fv.hashtags.join(" ")} />
                    <div><Submit>Save caption</Submit></div>
                  </Form>
                </details>
              </>
            ) : (
              <><h3>Instagram caption</h3><p style={{ margin: 0 }}>{fv.caption} <span className="muted">{fv.hashtags.join(" ")}</span></p></>
            )}
          </section>

          {!approvalInChoice && feedbackForm}
          {feedbackCard}

          <details className="more">
            <summary>More options <span className="muted">Scenes, checks, results, delete</span></summary>
            <div className="more-body stack">
              <div className="row">
                <Link href={`${back}?view=shots`} className="btn">See every scene and earlier versions</Link>
                <Link href={`${back}?view=results`} className="btn">Results</Link>
              </div>
              {checksDetails}
              {deleteForm("Delete this video", "danger")}
            </div>
          </details>
        </div>
      </div>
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
              <div><strong>It didn’t post</strong><p>Instagram did not accept the video. Reconnect or try again below.</p></div>
            </div>
          ) : (
            <div className="banner blue">
              <span className="banner-icon"><Icon name="send" /></span>
              <div><strong>{scheduled ? "Scheduled to post" : "Posting your video"}</strong><p>{scheduled ? `It will post to Instagram Reels at ${fmtDate(publishJob.next_attempt_at)}.` : "Sending it to Instagram Reels. This page updates on its own."}</p></div>
            </div>
          )}
          {!failed && !scheduled && <ProgressBar label="Posting to Instagram" />}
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
                  <Form action="retryPostAction">
                    <input type="hidden" name="final_video_id" value={fv.id} />
                    <input type="hidden" name="back" value={back} />
                    <Submit className="outline"><Icon name="refresh" size="sm" /> Retry</Submit>
                  </Form>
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
                  <div><span className="k">How</span><span className="v">{modeLabel}</span></div>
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
          <div className="card-head"><h3>Where it’s posted</h3></div>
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
          <p className="small muted" style={{ marginTop: 12 }}>To see views, likes and comments, open the post on Instagram.</p>
        </div>

        <div className="two">
          <div>{feedbackForm}{feedbackCard}</div>
          <div>{videoAlerts}</div>
        </div>
        <details className="more">
          <summary>More options <span className="muted">Scenes, checks, delete</span></summary>
          <div className="more-body stack">
            <div className="row"><Link href={`${back}?view=shots`} className="btn">See every scene and earlier versions</Link></div>
            {checksDetails}
            {deleteForm("Delete this video", "danger")}
          </div>
        </details>
      </>
    );
  }

  return (
    <Page
      back={{ label: "My videos", href: "/drafts" }}
      title={stage === "generating" && fv?.file_path && working ? "Updating your video" : TITLES[stage]}
      actions={actions}
    >
      <AutoRefresh active={working || preparing || (stage === "posting" && publishJob?.status !== "failed")} />
      <Flash searchParams={sp} />
      <p className="page-intro" style={{ marginTop: -8 }}>
        <strong style={{ color: "var(--text)" }}>{p.title}</strong>
        {p.original_prompt && p.original_prompt !== p.title && stage !== "generating" && <span> · you asked for “{p.original_prompt}”</span>}
      </p>
      {why && <p className="small"><strong>Why this idea:</strong> {why}.</p>}
      {p.failure_reason && <div className="alert error">{p.failure_reason}</div>}
      {(prepFailed || prepStalled) && (
        <div className="row" style={{ marginBottom: 14 }}>
          {prepStalled && <span className="small muted">This is taking longer than expected.</span>}
          <Form action="retryPrepareAction">
            <input type="hidden" name="project_id" value={id} />
            <Submit className="primary sm">Try again</Submit>
          </Form>
          {p.autopilot && brief && (
            <Form action="continueManuallyAction">
              <input type="hidden" name="project_id" value={id} />
              <Submit className="outline sm">Continue manually</Submit>
            </Form>
          )}
        </div>
      )}
      {p.status === "needs_review" && (
        <div className="alert error" role="alert">
          <strong>This video has a problem and is stopped.</strong> <a href="/staff/review">See what went wrong</a> and fix it.
        </div>
      )}
      {p.status === "qa" && stage !== "generating" && <div className="alert ok">Every scene is made. Rample is checking them before putting the video together.</div>}
      {body}
    </Page>
  );
}
