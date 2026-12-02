import { VoicePicker } from "@/components/VoicePicker";
import { normalizeVoice, VETTED_VOICES, VOICE_STYLE_LABEL, VOICE_STYLE_ORDER } from "@/lib/server/voice/settings";
import { elevenLabsConfigured } from "@/lib/server/voice/elevenlabs";
import { MusicPicker } from "@/components/MusicPicker";
import { businessMusic, composeAvailable, listTracks, videoMusicSummary } from "@/lib/server/music";
import Link from "next/link";
import { AutoRefresh } from "@/components/AutoRefresh";
import { Flash } from "@/components/Flash";
import { Form } from "@/components/Form";
import { Icon } from "@/components/Icon";
import { Page } from "@/components/Page";
import { Submit } from "@/components/Submit";
import { AskRample } from "@/components/AskRample";
import { PausedNote, ProgressBar, UpdatingNotice } from "@/components/Progress";
import { CaptionDesigner } from "@/components/CaptionDesigner";
import { getBusiness } from "@/lib/server/repo";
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
  const biz = await getBusiness(businessId);
  const usualVoice = normalizeVoice(biz.voice);
  const firstPhoto = scenes[0] ? assetMap.get(scenes[0].background_asset_id) : undefined;
  const [musicInfo, musicTracks, musicSettings] = await Promise.all([videoMusicSummary(p, ctx.base?.music_mood), listTracks(businessId, { projectId: id }), businessMusic(businessId)]);
  const used = (fv?.music_used ?? null) as { title?: string | null; kind?: string } | null;
  const usedTitle = used ? (used.kind === "none" ? "no music" : used.title ?? null) : null;

  return (
    <Page
      back={{ label: p.title, href: back }}
      title="Advanced editor"
      actions={<Link href={back} className="btn outline">Back to the video</Link>}
    >
      <AutoRefresh active={busy} />
      <Flash searchParams={sp} />
      {busy ? <UpdatingNotice /> : locked && <div className="alert info">{locked}</div>}
      {p.failure_reason && !locked && <div className="alert error">{p.failure_reason}</div>}
      <p className="small muted editor-note">
        <Icon name="info" size="sm" /> Only what you change is redone. Text, captions, style and voiceover changes reuse every animated scene, so they cost no video credits.
        Redoing or replacing a scene re-animates that scene only. A changed video waits for you before it is posted.
      </p>

      <div className="split narrow-side">
        <div>
          {/* Ask Rample */}
          <AskRample projectId={id} pending={pending} off={off} paused={busy} back={`${back}/editor`} />

          {/* Voiceover */}
          <Form action="editorSaveAction" className="card stack" id="voiceover">
            <input type="hidden" name="project_id" value={id} />
            <input type="hidden" name="note" value="Edited the voice and voiceover" />
            <h3>Voice and voiceover</h3>
            <p className="small muted" style={{ margin: 0 }}>Choose who reads this video and how it sounds, and edit what it says. The voiceover is read again; every animated scene is reused.</p>
            {busy && <PausedNote />}
            <fieldset disabled={off} className="stack plain">
              <VoicePicker
                voices={VETTED_VOICES.map((v) => ({ id: v.id, name: v.name, description: v.description }))}
                moods={VOICE_STYLE_ORDER.map((k) => ({ id: k, label: VOICE_STYLE_LABEL[k].label, hint: VOICE_STYLE_LABEL[k].hint }))}
                usual={{ voice_id: usualVoice.voice_id, style: usualVoice.style, speed: usualVoice.speed }}
                initial={ctx.videoVoice}
                samples={elevenLabsConfigured()}
              />
              <h4 style={{ margin: "8px 0 0" }}>What it says</h4>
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
              <div className="row"><Submit className="primary lg">Save voice and voiceover</Submit></div>
            </fieldset>
          </Form>

          {/* On-screen text and style */}
          <Form action="editorSaveAction" className="card stack" id="text">
            <input type="hidden" name="project_id" value={id} />
            <input type="hidden" name="note" value="Edited the on-screen text" />
            <h3>Words on the video</h3>
            <p className="small muted" style={{ margin: 0 }}>Choose how the words look and move. The preview shows exactly what the video will show. Saving only re-assembles the video: no scene is re-made.</p>
            {busy && <PausedNote />}
            <fieldset disabled={off} className="stack plain">
              <CaptionDesigner
                initial={style}
                brandColor={biz.brand_colors[0] ?? null}
                photoUrl={firstPhoto ? thumbUrl(firstPhoto.crop_path) : null}
                samples={{ headline: scenes.find((x) => x.on_screen_text.trim())?.on_screen_text || p.title, line: scenes.find((x) => x.voiceover.trim())?.voiceover || "Fresh cuts all week long", detail: null }}
                showWhat
              />
              <h3 style={{ margin: "10px 0 0" }}>Headline text for each scene</h3>
              {scenes.map((s) => (
                <div key={s.id} className="field">
                  <label htmlFor={`ost_${s.scene_order}`}>Scene {s.scene_order} text ({LIMITS.overlayMaxChars} max)</label>
                  <input id={`ost_${s.scene_order}`} name={`ost_${s.scene_order}`} type="text" maxLength={LIMITS.overlayMaxChars} defaultValue={s.on_screen_text} />
                </div>
              ))}
              <div className="hint">Text is drawn on top of the video, never inside the animation, so changing it reuses every scene.</div>
              <div className="row"><Submit className="primary lg">Save words and style</Submit></div>
            </fieldset>
          </Form>

          {/* Music */}
          <Form action="editorMusicAction" className="card stack" id="music">
            <AutoRefresh active={Boolean(musicInfo.composing)} ms={6000} />
            <input type="hidden" name="project_id" value={id} />
            <input type="hidden" name="back" value={`${back}/editor`} />
            <h3>Music</h3>
            <p className="small muted" style={{ margin: 0 }}>Choose the music for this video and how loud it is. Only the sound changes: no scene is re-made.</p>
            {busy && <PausedNote />}
            <fieldset disabled={off} className="stack plain">
              <MusicPicker scope="video" video={musicInfo.video} settings={musicSettings} planMood={musicInfo.choice.mood} composing={Boolean(musicInfo.composing)} usedTitle={usedTitle} tracks={musicTracks} composeAvailable={composeAvailable()} />
              <div className="row"><Submit className="primary lg">Save music</Submit></div>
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
                    {busy && <PausedNote />}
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
            {busy && <PausedNote />}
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
                      <Submit className="outline sm" disabled={off} confirm={`Re-animate scene ${s.scene_order} for a fresh take? About ${usd(cost)}; every other scene is reused.`}><Icon name="refresh" size="sm" /> Redo this scene</Submit>
                      <span className="small muted">about {usd(cost)}</span>
                    </Form>
                    <details>
                      <summary className="small">Replace this scene…</summary>
                      <Form action="editorSceneAction" className="stack" style={{ marginTop: 8 }}>
                        <input type="hidden" name="project_id" value={id} />
                        <input type="hidden" name="scene_order" value={s.scene_order} />
                        <input type="hidden" name="op" value="replace" />
                        {busy && <PausedNote />}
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
            {busy && <ProgressBar label="Updating the video" />}
            <div className="player-foot">
              <strong>{p.title}</strong>
              <span className="small muted">{busy ? "Updating the video…" : `${Math.round(runtime)}s · ${scenes.length} scenes · ${voiceMode === "continuous" ? "one voiceover" : "a line per scene"}`}</span>
            </div>
          </div>
        </aside>
      </div>
    </Page>
  );
}
