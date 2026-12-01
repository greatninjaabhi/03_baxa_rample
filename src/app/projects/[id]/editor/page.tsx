import Link from "next/link";
import { AutoRefresh } from "@/components/AutoRefresh";
import { Flash } from "@/components/Flash";
import { Form } from "@/components/Form";
import { Icon } from "@/components/Icon";
import { Page } from "@/components/Page";
import { Submit } from "@/components/Submit";
import { COLORS, POSITIONS, PRESETS, SIZES } from "@/lib/core/caption-style";
import { photoEligibility } from "@/lib/core/automation-rules";
import { LIMITS } from "@/lib/core/vocab";
import { requireUser } from "@/lib/server/auth";
import { editorContext, redoCost, type PendingEdit } from "@/lib/server/pipeline/editor";
import { getAssets } from "@/lib/server/repo";
import { signedUrl } from "@/lib/server/storage";
import { thumbUrl } from "@/lib/server/views";

export const maxDuration = 300;

const ROLE_LABEL: Record<string, string> = { hook: "Hook", showcase: "Showcase", proof: "Proof", cta: "Call to action" };
const words = (t: string) => (t.trim() ? t.trim().split(/\s+/).length : 0);
const usd = (n: number) => `$${n.toFixed(2)}`;
const label = (x: string) => x.replace(/_/g, " ");

/**
 * Advanced editor for a finished video. The main pages stay simple; everything
 * that changes a made video lives here, and only what changes is redone.
 */
export default async function EditorPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const { businessId } = await requireUser();
  const { id } = await params;
  const sp = await searchParams;
  const ctx = await editorContext(id, businessId);
  const { p, fv, scenes, voiceMode, style, locked } = ctx;
  const back = `/projects/${id}`;
  const busy = Boolean(locked?.startsWith("Rample is"));
  const assets = await getAssets(businessId);
  const assetMap = new Map(assets.map((a) => [a.id, a]));
  const usable = assets.filter((a) => photoEligibility(a).eligible);
  const costs = new Map(await Promise.all(scenes.map(async (s) => [s.scene_order, await redoCost(s)] as const)));
  const pending = p.pending_edit as unknown as PendingEdit | null;
  const runtime = scenes.reduce((t, s) => t + Number(s.duration_s), 0);
  const totalWords = scenes.reduce((t, s) => t + words(s.voiceover), 0);
  const fits = Math.ceil(Math.max(0, runtime - 0.5) * LIMITS.voiceoverWordsPerSecond);
  const off = Boolean(locked);

  return (
    <Page
      section="studio"
      active="draft"
      crumbs={["Content Studio", { label: "Draft", href: "/drafts" }, { label: p.title, href: back }, "Advanced editor"]}
      title="Advanced editor"
      actions={<Link href={back} className="btn outline">Back to the video</Link>}
    >
      <AutoRefresh active={busy} />
      <Flash searchParams={sp} />
      {locked && <div className="alert info">{locked}</div>}
      {p.failure_reason && !locked && <div className="alert error">{p.failure_reason}</div>}
      <p className="small muted editor-note">
        <Icon name="info" size="sm" /> Only what you change is redone. Text, captions, style and voiceover changes reuse every animated scene, so they cost no video credits.
        Redoing or replacing a scene re-animates that scene only. A changed video waits for you before it is posted.
      </p>

      <div className="split narrow-side">
        <div>
          {/* Ask Rample */}
          <section className="card stack" id="ask">
            <div className="card-head"><h3>Ask Rample</h3><span className="pill-ai"><Icon name="sparkle" size="sm" /> AI</span></div>
            {pending ? (
              <div className="stack">
                <div className="small muted">You asked: “{pending.instruction}”</div>
                <p style={{ margin: 0 }}><strong>{pending.plan.summary}</strong></p>
                {pending.plan.cannot_do && <div className="alert warn small">{pending.plan.cannot_do}</div>}
                <ul className="small plan-list">
                  {pending.plan.voice_mode && <li>Voiceover: {pending.plan.voice_mode === "continuous" ? "one voiceover across the whole video" : "a separate line for each scene"}</li>}
                  {pending.plan.text_style && <li>Text style: {Object.entries(pending.plan.text_style).filter(([, v]) => v).map(([k, v]) => `${label(k)} ${label(String(v))}`).join(", ")}</li>}
                  {pending.plan.caption !== null && <li>New post caption: “{pending.plan.caption}”</li>}
                  {pending.plan.hashtags !== null && <li>Hashtags: {pending.plan.hashtags.join(" ")}</li>}
                  {pending.plan.scenes.map((c) => (
                    <li key={c.scene_order}>
                      Scene {c.scene_order}:{" "}
                      {[
                        c.voiceover !== null && `says “${c.voiceover}”`,
                        c.on_screen_text !== null && `shows “${c.on_screen_text}”`,
                        c.duration_s !== null && `lasts ${c.duration_s}s`,
                        c.new_description !== null && `new scene: ${c.new_description}`,
                        c.background_asset_id !== null && `uses a different photo`,
                        c.redo && "a fresh take",
                      ].filter(Boolean).join("; ")}
                    </li>
                  ))}
                </ul>
                <div className="small">
                  {pending.rerender.length
                    ? <>Re-animates {pending.rerender.map((r) => `scene ${r.scene_order} (about ${usd(r.cost)})`).join(", ")}. Every other scene is reused.</>
                    : <>No scene is re-animated: no video credits.</>}
                </div>
                <div className="row">
                  <Form action="editorApplyPlanAction">
                    <input type="hidden" name="project_id" value={id} />
                    <Submit className="primary" confirm={pending.rerender.length ? `Apply this change? It re-animates ${pending.rerender.length} scene(s), about ${usd(pending.rerender.reduce((t, r) => t + r.cost, 0))}.` : undefined}>Apply</Submit>
                  </Form>
                  <Form action="editorDiscardPlanAction">
                    <input type="hidden" name="project_id" value={id} />
                    <Submit className="ghost">Discard</Submit>
                  </Form>
                </div>
              </div>
            ) : (
              <Form action="editorAskAction" className="stack">
                <input type="hidden" name="project_id" value={id} />
                <label htmlFor="instruction" className="small muted">Describe any change, for example “make the text bigger”, “say Book today in the last scene” or “redo scene 2 with a slower camera”. Rample shows you the plan and its cost first.</label>
                <textarea id="instruction" name="instruction" maxLength={600} required disabled={off} placeholder="What should change?" />
                <div className="row"><Submit className="primary"><Icon name="send" size="sm" /> Plan the change</Submit></div>
              </Form>
            )}
          </section>

          {/* Voiceover */}
          <Form action="editorSaveAction" className="card stack" id="voiceover">
            <input type="hidden" name="project_id" value={id} />
            <input type="hidden" name="note" value="Edited the voiceover" />
            <h3>Voiceover</h3>
            <fieldset disabled={off} className="stack plain">
              <div className="radio-row">
                <label><input type="radio" name="voice_mode" value="continuous" defaultChecked={voiceMode === "continuous"} /> One voiceover across the whole video <span className="muted small">(smooth, no pauses between scenes)</span></label>
                <label><input type="radio" name="voice_mode" value="per_scene" defaultChecked={voiceMode === "per_scene"} /> A separate line for each scene</label>
              </div>
              {scenes.map((s) => (
                <div key={s.id} className="field">
                  <label htmlFor={`vo_${s.scene_order}`}>Scene {s.scene_order} · {ROLE_LABEL[s.role] ?? s.role} · {Number(s.duration_s)}s</label>
                  <textarea id={`vo_${s.scene_order}`} name={`vo_${s.scene_order}`} defaultValue={s.voiceover} rows={2} />
                </div>
              ))}
              <div className="hint">
                {voiceMode === "continuous"
                  ? `Read as one script: ${totalWords} words; a ${runtime}s video fits about ${fits}.`
                  : `Each line must fit its scene (about ${LIMITS.voiceoverWordsPerSecond} words per second).`}{" "}
                Changing the words or the mode re-reads the voiceover; the animated scenes are reused.
              </div>
              <div className="row"><Submit className="primary">Save voiceover</Submit></div>
            </fieldset>
          </Form>

          {/* On-screen text and style */}
          <Form action="editorSaveAction" className="card stack" id="text">
            <input type="hidden" name="project_id" value={id} />
            <input type="hidden" name="note" value="Edited the on-screen text" />
            <h3>On-screen text</h3>
            <fieldset disabled={off} className="stack plain">
              <div className="two">
                <div>
                  <label htmlFor="text_mode">What shows on the video</label>
                  <select id="text_mode" name="text_mode" defaultValue={style.text_mode}>
                    <option value="details_only">Business details only (offer, hours, address)</option>
                    <option value="captions">The text below, plus subtitles of the voiceover</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="preset">Style</label>
                  <select id="preset" name="preset" defaultValue={style.preset ?? ""}>
                    <option value="">Default</option>
                    {PRESETS.map((x) => <option key={x} value={x}>{label(x)}</option>)}
                  </select>
                </div>
                <div>
                  <label htmlFor="position">Position</label>
                  <select id="position" name="position" defaultValue={style.position}>{POSITIONS.map((x) => <option key={x} value={x}>{label(x)}</option>)}</select>
                </div>
                <div>
                  <label htmlFor="size">Size</label>
                  <select id="size" name="size" defaultValue={style.size}>{SIZES.map((x) => <option key={x} value={x}>{label(x)}</option>)}</select>
                </div>
                <div>
                  <label htmlFor="color">Colors</label>
                  <select id="color" name="color" defaultValue={style.color}>{COLORS.map((x) => <option key={x} value={x}>{label(x)}</option>)}</select>
                </div>
              </div>
              {scenes.map((s) => (
                <div key={s.id} className="field">
                  <label htmlFor={`ost_${s.scene_order}`}>Scene {s.scene_order} text ({LIMITS.overlayMaxChars} max)</label>
                  <input id={`ost_${s.scene_order}`} name={`ost_${s.scene_order}`} type="text" maxLength={LIMITS.overlayMaxChars} defaultValue={s.on_screen_text} />
                </div>
              ))}
              <div className="hint">Text is drawn on top of the video, never inside the animation, so changing it reuses every scene.</div>
              <div className="row"><Submit className="primary">Save text</Submit></div>
            </fieldset>
          </Form>

          {/* Post caption */}
          {fv && (
            <div className="card stack" id="caption">
              <h3>Post caption</h3>
              {fv.publish_state === "posted" ? (
                <p className="small muted">This video is already posted, so its caption cannot change.</p>
              ) : (
                <>
                  <Form action="editorSaveAction" className="stack">
                    <input type="hidden" name="project_id" value={id} />
                    <fieldset disabled={off} className="stack plain">
                      <textarea name="caption" defaultValue={fv.caption} maxLength={2200} aria-label="Caption" />
                      <input name="hashtags" type="text" defaultValue={fv.hashtags.join(" ")} aria-label="Hashtags" />
                      <div className="row"><Submit className="primary">Save caption</Submit></div>
                    </fieldset>
                  </Form>
                  <Form action="regenerateCaptionAction" className="row">
                    <input type="hidden" name="project_id" value={id} />
                    <input type="hidden" name="back" value={`${back}/editor#caption`} />
                    <input name="instruction" type="text" maxLength={200} placeholder="Optional: shorter, more playful…" aria-label="How to rewrite the caption" disabled={off} />
                    <Submit><Icon name="sparkle" size="sm" /> Write a new caption</Submit>
                  </Form>
                </>
              )}
            </div>
          )}

          {/* Scenes */}
          <div className="card stack" id="scenes">
            <h3>Scenes</h3>
            <p className="small muted" style={{ margin: 0 }}>Redo a scene for a fresh take, or replace it with a new description or photo. Only that scene is re-animated.</p>
            {scenes.map((s) => {
              const clip = s.clip_path ? signedUrl(s.clip_path, 3600) : null;
              const photo = assetMap.get(s.background_asset_id);
              const cost = costs.get(s.scene_order) ?? 0;
              return (
                <div key={s.id} className="scene-edit">
                  {clip ? <video src={clip} poster={photo ? thumbUrl(photo.crop_path) : undefined} controls playsInline preload="metadata" muted /> : <div className="scene-thumb" />}
                  <div className="stack">
                    <strong>Scene {s.scene_order} · {ROLE_LABEL[s.role] ?? s.role} · {Number(s.duration_s)}s</strong>
                    <span className="small muted">{s.motion_prompt}</span>
                    <Form action="editorSceneAction" className="row">
                      <input type="hidden" name="project_id" value={id} />
                      <input type="hidden" name="scene_order" value={s.scene_order} />
                      <input type="hidden" name="op" value="redo" />
                      <Submit className="outline sm" confirm={`Re-animate scene ${s.scene_order} for a fresh take? About ${usd(cost)}; every other scene is reused.`}><Icon name="refresh" size="sm" /> Redo this scene</Submit>
                      <span className="small muted">about {usd(cost)}</span>
                    </Form>
                    <details>
                      <summary className="small">Replace this scene…</summary>
                      <Form action="editorSceneAction" className="stack" style={{ marginTop: 8 }}>
                        <input type="hidden" name="project_id" value={id} />
                        <input type="hidden" name="scene_order" value={s.scene_order} />
                        <input type="hidden" name="op" value="replace" />
                        <fieldset disabled={off} className="stack plain">
                          <label htmlFor={`desc_${s.scene_order}`}>What the new scene shows and how it moves</label>
                          <textarea id={`desc_${s.scene_order}`} name="description" maxLength={600} placeholder={s.motion_prompt} />
                          <label htmlFor={`photo_${s.scene_order}`}>Photo</label>
                          <select id={`photo_${s.scene_order}`} name="background_asset_id" defaultValue="">
                            <option value="">Keep the same photo</option>
                            {usable.filter((a) => a.id !== s.background_asset_id).map((a) => <option key={a.id} value={a.id}>{label(a.area ?? "photo")}: {a.subject || a.id}</option>)}
                          </select>
                          <div className="row"><Submit className="primary sm" confirm={`Replace scene ${s.scene_order}? It is re-animated (about ${usd(cost)}); every other scene is reused.`}>Replace scene</Submit></div>
                        </fieldset>
                      </Form>
                    </details>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <aside>
          <div className="player editor-player">
            {fv?.file_path ? (
              <video src={signedUrl(fv.file_path, 3600) ?? undefined} poster={signedUrl(fv.poster_path, 3600) ?? undefined} controls playsInline preload="metadata" />
            ) : <div className="summary-media" />}
            <div className="player-foot">
              <strong>{p.title}</strong>
              <span className="small muted">{busy ? "Updating…" : `${Math.round(runtime)}s · ${scenes.length} scenes · ${voiceMode === "continuous" ? "one voiceover" : "a line per scene"}`}</span>
            </div>
          </div>
        </aside>
      </div>
    </Page>
  );
}
