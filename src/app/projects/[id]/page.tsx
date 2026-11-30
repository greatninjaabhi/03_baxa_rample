import Link from "next/link";
import {
  answerQuestionAction,
  approveAction,
  captionAction,
  deleteProjectAction,
  editBriefAction,
  exportAction,
  feedbackAction,
  generateStoryboardAction,
  postManualAction,
  reviseChatAction,
  reviseInlineAction,
  approvePlanAction,
  regenerateCaptionAction,
  restyleAction,
  retryVoiceAction,
} from "../../actions";
import { normalizeCaptionStyle, PRESETS } from "@/lib/core/caption-style";
import { AutoRefresh } from "@/components/AutoRefresh";
import { Flash } from "@/components/Flash";
import { Submit } from "@/components/Submit";
import { photoEligibility } from "@/lib/core/automation-rules";
import { canApprove, canEdit } from "@/lib/core/pipeline-rules";
import { requireUser } from "@/lib/server/auth";
import { maybe, q } from "@/lib/server/db";
import { latestFinalVideo } from "@/lib/server/pipeline/assemble";
import { getProject, getScenes, latestVersion, type Version } from "@/lib/server/pipeline/storyboard";
import { getAssets, getRegistry } from "@/lib/server/repo";
import { signedUrl } from "@/lib/server/storage";
import { badgeClass, fmtDate, STATUS_LABEL, thumbUrl } from "@/lib/server/views";

// Approving runs the render driver after the response (see approveAction), within this limit.
export const maxDuration = 300;

const TREATMENT_BADGE: Record<string, string> = { animate: "AI-animated", end_card: "AI-animated end card" };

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
  const decisions = shown
    ? await q<{ scene_id: string; model_id: string | null; reason: string; confidence: string; fallback: string[]; source: string; flagged: boolean }>(
        "SELECT * FROM router_decisions WHERE storyboard_version_id = $1 ORDER BY created_at",
        [shown.id],
      )
    : [];
  const jobs = await q<{ scene_id: string; model_id: string; status: string; attempt_number: number; submitted_at: Date | null; finished_at: Date | null; credits_used: number; estimated_credits: number; failure_kind: string | null }>(
    "SELECT * FROM render_jobs WHERE project_id = $1 ORDER BY created_at",
    [id],
  );
  const fv = await latestFinalVideo(id);
  const feedback = fv ? await maybe<{ thumb: string; reason: string | null; stars: number | null }>("SELECT * FROM video_feedback WHERE final_video_id = $1", [fv.id]) : null;
  const publishJob = fv ? await maybe<{ status: string; permalink: string | null; error: string | null }>("SELECT * FROM publish_jobs WHERE final_video_id = $1", [fv.id]) : null;
  const checks = fv ? await q<{ check_name: string; passed: boolean; detail: string; created_at: Date }>("SELECT * FROM check_results WHERE final_video_id = $1 ORDER BY created_at DESC LIMIT 16", [fv.id]) : [];
  const editable = shown && latest && shown.id === latest.id && canEdit(latest).ok && p.origin !== "auto";
  const approvable = shown && latest && p.origin !== "auto" && canApprove(shown, latest.version).ok;
  const working = ["rendering", "assembling", "qa"].includes(p.status);
  const run = p.run_id ? await maybe<{ status: string; created_at: Date }>("SELECT status, created_at FROM automation_runs WHERE id = $1", [p.run_id]) : null;
  const awaitingPlan = run?.status === "awaiting_plan";
  const why = p.idea_context?.why;
  const usedStyle = fv?.caption_style_used ? normalizeCaptionStyle(fv.caption_style_used) : null;
  const qaChecks = shown ? await q<{ scene_id: string; fidelity: number; issues: string[]; verdict: string; notes: string }>("SELECT * FROM visual_checks WHERE storyboard_version_id = $1 ORDER BY created_at DESC", [shown.id]) : [];
  const ready = fv && fv.file_path && ["passed", "person_approved"].includes(fv.technical_check_status);
  const changeable = fv && fv.file_path && fv.publish_state !== "posted" && scenes.every((s) => s.clip_path);
  const brief = p.improved_brief;
  const eligible = assets.filter((a) => photoEligibility(a).eligible);
  const back = `/projects/${id}`;

  return (
    <>
      <AutoRefresh active={working} />
      <div className="row" style={{ justifyContent: "space-between" }}>
        <div>
          <h1>{p.title}</h1>
          <div className="row small">
            <span className={badgeClass(p.status)}>{STATUS_LABEL[p.status] ?? p.status}</span>
            <span className="badge">{p.origin === "auto" ? "Scheduled (Automatic Mode)" : p.origin === "suggested" ? "From Suggest ideas" : "Manual Mode"}</span>
            {p.original_prompt && <span className="muted">“{p.original_prompt}”</span>}
          </div>
        </div>
        <form action={deleteProjectAction}>
          <input type="hidden" name="project_id" value={id} />
          <Submit className="danger" confirm="Delete this whole project? In-flight renders are cancelled where the provider allows it.">Delete project</Submit>
        </form>
      </div>
      <Flash searchParams={sp} />
      {why && <p className="small"><strong>Why this idea:</strong> {why}.</p>}
      {awaitingPlan && (
        <form action={approvePlanAction} className="alert warn row">
          <input type="hidden" name="project_id" value={id} />
          <span><strong>This automatic video is waiting for you.</strong> Check the storyboard below; approving it starts rendering. The plan expires 3 days after it was made.</span>
          <Submit className="primary" confirm="Approve this plan and start rendering?">Approve the plan</Submit>
        </form>
      )}
      {p.failure_reason && <div className="alert error">{p.failure_reason}</div>}
      {p.status === "needs_review" && (
        <div className="alert error" role="alert">
          <strong>This video has a problem and is stopped.</strong> <a href="/staff/review">Open the Review tab</a> to see what went wrong and fix it.
        </div>
      )}

      {/* Brief */}
      {brief && (
        <details className="card" open={!latest}>
          <summary><strong>Brief</strong></summary>
          {p.brief_warnings.length > 0 && <div className="alert warn">{p.brief_warnings.map((w) => <div key={w}>{w}</div>)}</div>}
          {p.clarifying_question && !latest && (
            <form action={answerQuestionAction} className="card stack">
              <input type="hidden" name="project_id" value={id} />
              <label htmlFor="answer">One question: {p.clarifying_question}</label>
              <input id="answer" name="answer" type="text" placeholder="Your answer (leave blank to skip)" />
              <Submit>Answer</Submit>
            </form>
          )}
          {!latest ? (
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
          ) : (
            <dl className="small">
              <dt><strong>Goal</strong></dt><dd>{brief.goal}</dd>
              <dt><strong>Offer</strong></dt><dd>{brief.offer ?? "None"}</dd>
              <dt><strong>Audience · tone</strong></dt><dd>{brief.audience} · {brief.tone}</dd>
              <dt><strong>Hook idea</strong></dt><dd>{brief.hook_idea}</dd>
              <dt><strong>Call to action</strong></dt><dd>{brief.call_to_action}</dd>
            </dl>
          )}
          {!latest && (
            <form action={generateStoryboardAction} style={{ marginTop: 10 }}>
              <input type="hidden" name="project_id" value={id} />
              <Submit className="primary">Draft storyboard</Submit>
            </form>
          )}
        </details>
      )}

      {/* Storyboard */}
      {shown && (
        <>
          <h2>Storyboard · version {shown.version} <span className={badgeClass(shown.state)}>{shown.state.replace(/_/g, " ")}</span></h2>
          <div className="row">
            <span>Runtime <strong>{Number(shown.runtime_s)}s</strong></span>
            <span>{scenes.length} AI-animated scenes</span>
            {shown.change_note && <span className="muted small">{shown.change_note}</span>}
          </div>
          {shown.validation_warnings.length > 0 && <div className="alert warn">{shown.validation_warnings.map((w) => <div key={w}>{w}</div>)}</div>}
          <p className="small muted">Preview: your actual photos with the text mocked up. Every scene is animated by a top AI video model after approval.</p>
          <div className="filmstrip">
            {scenes.map((s) => {
              const a = assetMap.get(s.background_asset_id);
              const d = decisions.find((x) => x.scene_id === s.id);
              const sceneJobs = jobs.filter((j) => j.scene_id === s.id);
              return (
                <div key={s.id} className="scene">
                  <div className="frame">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    {a && <img src={thumbUrl(a.crop_path)} alt={a.subject} style={s.treatment === "end_card" ? { filter: "brightness(.7)" } : undefined} />}
                    {s.on_screen_text && <div className="overlay" style={s.treatment === "end_card" ? { top: "45%" } : undefined}>{s.on_screen_text}</div>}
                    {s.voiceover && <div className="caption">{s.voiceover}</div>}
                  </div>
                  <div className="body stack">
                    <div className="row">
                      <strong>{s.scene_order}. {s.role.toUpperCase()}</strong>
                      <span className="muted">{Number(s.duration_s)}s</span>
                      <span className="badge accent">{TREATMENT_BADGE[s.treatment] ?? "AI-animated"}</span>
                    </div>
                    {d && (
                      <details>
                        <summary className="small">why</summary>
                        <div className="small">
                          <div><strong>{modelName(d.model_id)}</strong> ({d.confidence} confidence{d.source !== "claude" ? `, ${d.source}` : ""})</div>
                          <div>{d.reason}</div>
                          {d.fallback.length > 0 && <div className="muted">Fallback: {d.fallback.map(modelName).join(", ")}</div>}
                        </div>
                      </details>
                    )}
                    {s.route_flag && <span className="badge warn small">{s.route_flag.replace(/_/g, " ")}</span>}
                    {sceneJobs.length > 0 && (
                      <span className="small">Render: <span className={badgeClass(s.render_status)}>{s.render_status.replace(/_/g, " ")}</span>{sceneJobs.length > 1 ? ` · ${sceneJobs.length} attempts` : ""}</span>
                    )}
                    {editable && (
                      <details>
                        <summary className="small">Edit</summary>
                        <form action={reviseInlineAction} className="stack small" style={{ marginTop: 6 }}>
                          <input type="hidden" name="project_id" value={id} />
                          <input type="hidden" name="scene_order" value={s.scene_order} />
                          <label>On-screen text (90 max)<input type="text" name="on_screen_text" maxLength={90} defaultValue={s.on_screen_text} /></label>
                          <label>Voiceover<textarea name="voiceover" defaultValue={s.voiceover} /></label>
                          <label>Seconds<input type="number" name="duration_s" min={1} max={8} step="0.5" defaultValue={Number(s.duration_s)} /></label>
                          <label>Photo
                            <select name="background_asset_id" defaultValue={s.background_asset_id}>
                              {eligible.map((x) => <option key={x.id} value={x.id}>{x.area?.replace(/_/g, " ")} · {x.subject.slice(0, 24)}</option>)}
                            </select>
                          </label>
                          <label>Treatment
                            <select name="treatment" defaultValue={s.treatment}>
                              <option value="animate">AI-animated scene</option>
                              <option value="end_card">AI-animated end card (logo and call to action)</option>
                            </select>
                          </label>
                          <Submit>Save as new version</Submit>
                        </form>
                      </details>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {editable && (
            <form action={reviseChatAction} className="card stack">
              <input type="hidden" name="project_id" value={id} />
              <label htmlFor="instruction">Ask for a change</label>
              <input id="instruction" name="instruction" type="text" placeholder="e.g. make it shorter, open on the storefront, friendlier voiceover" required />
              <Submit>Revise</Submit>
            </form>
          )}
          {latest && !canEdit(latest).ok && <p className="muted small">Editing is locked while this version renders or is in review.</p>}
          {approvable && (
            <form action={approveAction} className="card row">
              <input type="hidden" name="project_id" value={id} />
              <input type="hidden" name="version" value={shown.version} />
              <span>Approving starts rendering every scene with the best AI video model for it.</span>
              <Submit className="primary" confirm={`Approve version ${shown.version} and start rendering?`}>Approve</Submit>
            </form>
          )}
          {shown && latest && shown.id !== latest.id && <p className="muted small">Only the latest version (v{latest.version}) can be approved.</p>}

          {versions.length > 1 && (
            <details className="card">
              <summary>Versions ({versions.length})</summary>
              <ul className="small">
                {versions.map((v) => (
                  <li key={v.id}>
                    <Link href={`/projects/${id}?v=${v.version}`}>v{v.version}</Link> · {v.source} · {v.state} · {v.change_note} · {fmtDate(v.created_at)}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}

      {/* Render progress */}
      {p.status === "qa" && <div className="alert ok">Every clip is rendered. Rample is checking them for visible problems before assembling the video.</div>}
      {jobs.length > 0 && working && (
        <div className="card">
          <h3>Rendering</h3>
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
          <p className="small muted">You can leave this page; rendering continues on the server.</p>
        </div>
      )}

      {/* Final video */}
      {fv && fv.file_path && (
        <>
          <h2>Your video</h2>
          <div className="two">
            <div>
              <video className="final" src={signedUrl(fv.file_path, 3600) ?? undefined} poster={signedUrl(fv.poster_path, 3600) ?? undefined} controls playsInline preload="metadata" />
              <div className="row small" style={{ marginTop: 8 }}>
                <span className={badgeClass(fv.technical_check_status)}>technical check {fv.technical_check_status.replace(/_/g, " ")}</span>
                <span className={badgeClass(fv.publish_state)}>{STATUS_LABEL[fv.publish_state]}</span>
                {fv.review_status === "pending" && <span className="badge warn">Waiting in the Review tab</span>}
              </div>
              <div className="row" style={{ marginTop: 8 }}>
                <form action={exportAction}><input type="hidden" name="final_video_id" value={fv.id} /><Submit>Download</Submit></form>
                {(p.origin !== "auto" || fv.publish_state === "held") && fv.publish_state !== "posted" && (["passed", "person_approved"].includes(fv.technical_check_status) || fv.voice_status === "failed") && (
                  <form action={postManualAction} className="row">
                    <input type="hidden" name="final_video_id" value={fv.id} />
                    <input type="hidden" name="back" value={back} />
                    {fv.voice_status === "failed" && !fv.voice_confirmed_by && <label className="row small" style={{ fontWeight: 400 }}><input type="checkbox" name="confirm_no_voice" /> Post it without a voiceover</label>}
                    <Submit confirm={fv.voice_status === "failed" ? "This video has no voiceover. Post it to Instagram anyway, with the AI-generated label?" : "Post this video to your Instagram account with the AI-generated label?"}>Post to Instagram</Submit>
                  </form>
                )}
              </div>
              {publishJob && (
                <p className="small">Publish: <span className={badgeClass(publishJob.status)}>{publishJob.status === "queued" ? "Queued" : publishJob.status === "publishing" ? "Publishing" : publishJob.status === "published" ? "Published" : publishJob.status === "held" ? "Held" : "Failed"}</span>
                  {publishJob.permalink && <> · <a href={publishJob.permalink} target="_blank" rel="noreferrer">View post</a></>}
                  {publishJob.error && publishJob.status !== "published" && <span className="muted"> · {publishJob.error}</span>}
                </p>
              )}
              {fv.held_reason && <div className="alert warn">{fv.publish_state === "held" || fv.publish_state === "awaiting_approval" ? "Held: " : ""}{fv.held_reason}</div>}
              {fv.voice_status === "failed" && (
                <form action={retryVoiceAction} className="alert error stack">
                  <input type="hidden" name="project_id" value={id} />
                  <span><strong>The voiceover could not be generated.</strong> {fv.voice_detail}</span>
                  {changeable && <div><Submit>Retry voiceover</Submit></div>}
                </form>
              )}
              {fv.voice_status === "builtin" && <p className="small alert warn">This video uses the basic built-in voice. {changeable && <span>Connect ElevenLabs, then <form action={retryVoiceAction} className="inline"><input type="hidden" name="project_id" value={id} /><button type="submit" className="ghost">retry the voiceover</button></form>.</span>}</p>}
              {fv.qa_verdict && fv.qa_verdict !== "skipped" && (
                <p className="small">Visual check: <span className={badgeClass(fv.qa_verdict === "pass" ? "passed" : fv.qa_verdict === "borderline" ? "borderline" : "failed")}>{fv.qa_verdict}</span> <span className="muted">{fv.qa_detail}</span>
                  {p.origin !== "auto" && fv.qa_verdict !== "pass" && <span className="muted"> (a warning only: watch the video before posting)</span>}
                </p>
              )}
              {fv.publish_state === "awaiting_approval" && fv.expires_at && <p className="small muted">Expires {fmtDate(fv.expires_at)} if not approved.</p>}
            </div>
            <div className="stack">
              {fv.publish_state !== "posted" && ["passed", "person_approved"].includes(fv.technical_check_status) ? (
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
              {["passed", "person_approved"].includes(fv.technical_check_status) && (
                feedback ? (
                  <div className="card small">
                    <strong>Your rating</strong>
                    <p>{feedback.thumb === "up" ? "👍 Thumbs up" : "👎 Thumbs down"}{feedback.stars ? ` · ${"★".repeat(feedback.stars)}${"☆".repeat(5 - feedback.stars)}` : ""}</p>
                    {feedback.reason && <p className="muted">{feedback.reason}</p>}
                  </div>
                ) : (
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
                )
              )}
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
              {fv.publish_state !== "posted" && (
                <form action={regenerateCaptionAction} className="card stack small">
                  <input type="hidden" name="project_id" value={id} />
                  <strong>Regenerate caption</strong>
                  <input name="instruction" type="text" maxLength={200} placeholder="Optional: shorter, more playful, mention the weekend" />
                  <Submit>Write a new caption</Submit>
                </form>
              )}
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
            </div>
          </div>
        </>
      )}
      {fv && fv.technical_check_status === "failed" && <div className="alert warn">The video failed its technical check after a reassembly and is with the Rample team.</div>}
    </>
  );
}
