import { UpdatingNotice } from "@/components/Progress";
import Link from "next/link";
import { ChipFill } from "@/components/ChipFill";
import { Flash } from "@/components/Flash";
import { Icon } from "@/components/Icon";
import { Page } from "@/components/Page";
import { Submit } from "@/components/Submit";
import { photoEligibility } from "@/lib/core/automation-rules";
import { canEdit } from "@/lib/core/pipeline-rules";
import { LIMITS } from "@/lib/core/vocab";
import { requireUser } from "@/lib/server/auth";
import { q } from "@/lib/server/db";
import { getProject, getScenes, latestVersion, type Version } from "@/lib/server/pipeline/storyboard";
import { getAssets, getRegistry } from "@/lib/server/repo";
import { signedUrl } from "@/lib/server/storage";
import { badgeClass, fmtDate, thumbUrl } from "@/lib/server/views";
import { Form } from "@/components/Form";

export const maxDuration = 300;

const TREATMENT_BADGE: Record<string, string> = { animate: "AI-animated", end_card: "AI-animated end card" };
const ROLE_LABEL: Record<string, string> = { hook: "Hook", showcase: "Showcase", proof: "Proof", cta: "Call to action" };

/** Figma "2b · Manual mode — edit shot (text-based)". Saving makes a new storyboard version. */
export default async function EditShot({ params, searchParams }: { params: Promise<{ id: string; n: string }>; searchParams: Promise<Record<string, string>> }) {
  const { businessId } = await requireUser();
  const { id, n } = await params;
  const sp = await searchParams;
  const p = await getProject(id, businessId);
  const latest = await latestVersion(id);
  const versions = await q<Version>("SELECT * FROM storyboard_versions WHERE project_id = $1 ORDER BY version DESC", [id]);
  const shown = (sp.v && versions.find((v) => v.version === Number(sp.v))) || latest;
  const scenes = shown ? await getScenes(shown.id) : [];
  const order = Number(n);
  const s = scenes.find((x) => x.scene_order === order);
  const manual = `/projects/${id}?view=shots`;
  if (!shown || !s) {
    return (
      <Page section="studio" active="draft" crumbs={["Content Studio", { label: "Draft", href: "/drafts" }, { label: p.title, href: `/projects/${id}` }]} title="Scene not found">
        <div className="empty"><p>This version has no scene {n}.</p><Link href={manual} className="btn outline">Back to the plan</Link></div>
      </Page>
    );
  }
  const assets = await getAssets(businessId);
  const a = assets.find((x) => x.id === s.background_asset_id);
  const eligible = assets.filter((x) => photoEligibility(x).eligible);
  const registry = await getRegistry();
  const modelName = (m: string | null) => registry.find((x) => x.model_id === m)?.display_name ?? m ?? "";
  const d = (await q<{ model_id: string | null; reason: string; confidence: string; fallback: string[]; source: string }>(
    "SELECT * FROM router_decisions WHERE storyboard_version_id = $1 AND scene_id = $2 ORDER BY created_at DESC LIMIT 1",
    [shown.id, s.id],
  ))[0];
  const attempts = (await q<{ n: number }>("SELECT COUNT(*)::int AS n FROM render_jobs WHERE scene_id = $1", [s.id]))[0]?.n ?? 0;
  const editable = latest && shown.id === latest.id && canEdit(latest).ok && p.origin !== "auto";
  const clip = s.clip_path ? signedUrl(s.clip_path, 3600) : null;
  const words = s.voiceover.trim() ? s.voiceover.trim().split(/\s+/).length : 0;
  const desc = s.subject_description || s.on_screen_text || ROLE_LABEL[s.role];
  const self = `/projects/${id}/shots/${order}`;
  const dis = !editable;
  // The storyboard rules, shown before saving so an edit is never rejected by surprise.
  const maxDur = order === 1 ? LIMITS.hookMax : LIMITS.sceneMax;
  const voiceMin = Math.max(LIMITS.sceneMin, Math.ceil((words / LIMITS.voiceoverWordsPerSecond) * 2) / 2);
  const minDur = Math.min(maxDur, LIMITS.sceneMin);

  return (
    <Page
      section="studio"
      active="draft"
      crumbs={["Content Studio", { label: "Draft", href: "/drafts" }, { label: p.title, href: manual }]}
      title={<>Scene {order} ·{desc.length > 40 ? `${desc.slice(0, 39)}…` : desc}</>}
      actions={
        <>
          <Link href={manual} className="btn outline">{editable ? "Discard" : "Back"}</Link>
          {editable && <button type="submit" form="shot-form" className="primary"><Icon name="check" size="sm" /> Done editing</button>}
        </>
      }
    >
      <Flash searchParams={sp} />
      {!editable && ["rendering", "assembling", "qa"].includes(p.status) ? <UpdatingNotice /> : !editable && (
        <div className="alert info">
          {latest && shown.id !== latest.id ? <>You are viewing version {shown.version}. Only the latest version (v{latest.version}) can be edited. <Link href={`/projects/${id}/shots/${order}`}>Edit the latest</Link></>
            : p.origin === "auto" ? "Auto-posting videos are not changed scene by scene here. Use the Advanced editor once the video is made."
            : `${canEdit(latest).reason ?? "This version cannot be edited."} Open it from Draft once it has finished to make a new version.`}
        </div>
      )}
      {shown.validation_warnings.length > 0 && <div className="alert warn">{shown.validation_warnings.map((w) => <div key={w}>{w}</div>)}</div>}

      {/* The shot fields below belong to this form through their form="shot-form" attribute. */}
      <Form id="shot-form" action="reviseInlineAction">
        <input type="hidden" name="project_id" value={id} />
        <input type="hidden" name="scene_order" value={order} />
      </Form>

      <div className="split wide-side" style={{ gridTemplateColumns: undefined }}>
        <div>
          <div className="card">
            <div className="card-head"><h3>Preview</h3><span className="badge good">{latest && shown.id === latest.id ? "Current version" : `Version ${shown.version}`}</span></div>
            <div className="shot-media" style={{ aspectRatio: "16 / 10" }}>
              {clip ? <video src={clip} poster={a ? thumbUrl(a.crop_path) : undefined} controls playsInline preload="metadata" />
                : a && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={thumbUrl(a.crop_path)} alt={a.subject} style={s.treatment === "end_card" ? { filter: "brightness(.7)" } : undefined} />
                )}
              <span className="tag">{s.treatment === "end_card" ? "End card" : ROLE_LABEL[s.role]}</span>
              {s.on_screen_text && <div className="overlay-text">{s.on_screen_text}</div>}
            </div>
            <p className="small muted" style={{ marginTop: 10, marginBottom: 0 }}><Icon name="info" size="sm" /> {clip ? "This is the finished scene. Text changes show up after you approve the new version." : "Your photo with the text mocked up. The scene is brought to life with AI video after you approve."}</p>
          </div>

          <div className="card">
            <h3 className="panel-title">Version history</h3>
            <div className="version-list">
              {versions.map((v) => (
                <Link key={v.id} href={v.id === latest?.id ? self : `${self}?v=${v.version}`} className={v.id === shown.id ? "version-item current" : "version-item"}>
                  <div>
                    <div>v{v.version} · {v.change_note || (v.source === "generated" ? "Original" : v.source)}</div>
                    <div className="small">{v.source === "generated" ? "Generated automatically" : v.source} · {fmtDate(v.created_at)}</div>
                  </div>
                  {v.id === shown.id ? <span className="badge good">Viewing</span> : v.id === latest?.id ? <span className="badge">Current</span> : <span className="btn sm outline" aria-hidden="true"><Icon name="undo" size="sm" /> View</span>}
                </Link>
              ))}
            </div>
          </div>

          <div className="card">
            <div className="card-head"><h3>Scene {order} voiceover</h3><span className="pill-ai"><Icon name="pencil" size="sm" /> Text</span></div>
            <p className="small muted">Edit the words below. The audio is generated from this text when the video is made.</p>
            <textarea form="shot-form" name="voiceover" defaultValue={s.voiceover} disabled={dis} aria-label={`Scene ${order} voiceover`} />
            <div className="hint">{words} words · about {Math.max(1, Math.round(words / 2.5))}s when spoken · shot is {Number(s.duration_s)}s</div>
          </div>
        </div>

        <div>
          <div className="card">
            <div className="card-head"><h3>What the scene shows</h3><span className="pill-ai"><Icon name="pencil" size="sm" /> Text</span></div>
            <p className="small muted">Rample uses this description to make the scene. Change the wording, then press Done editing.</p>
            <textarea form="shot-form" name="motion_prompt" defaultValue={s.motion_prompt} maxLength={600} disabled={dis} aria-label="What the scene shows" style={{ borderColor: editable ? "var(--accent)" : undefined }} />
            <div className="hint">{s.motion_prompt.length} / 600</div>

            {editable && (
              <Form action="reviseChatAction" style={{ marginTop: 18 }}>
                <input type="hidden" name="project_id" value={id} />
                <input type="hidden" name="scene_order" value={order} />
                <input type="hidden" name="back" value={self} />
                <label htmlFor="shot-instruction">Or describe what to change</label>
                <div className="input-send">
                  <input id="shot-instruction" name="instruction" type="text" required placeholder="e.g. Keep the camera closer and make the pace slower" />
                  <Submit className="primary"><Icon name="send" size="sm" /></Submit>
                </div>
                <div style={{ marginTop: 10 }}>
                  <ChipFill target="shot-instruction" chips={["Warmer lighting", "Closer camera", "Slower pace", "Simpler background"]} />
                </div>
              </Form>
            )}
          </div>

          <div className="card">
            <h3 className="panel-title">Scene details</h3>
            <div className="field">
              <label htmlFor="on_screen_text">On-screen text (90 max)</label>
              <input id="on_screen_text" form="shot-form" type="text" name="on_screen_text" maxLength={90} defaultValue={s.on_screen_text} disabled={dis} />
            </div>
            <div className="two" style={{ marginTop: 18 }}>
              <div>
                <label htmlFor="duration_s">Duration (seconds)</label>
                <input id="duration_s" form="shot-form" type="number" name="duration_s" min={minDur} max={maxDur} step="0.5" defaultValue={Number(s.duration_s)} disabled={dis} aria-describedby="duration-hint" />
                <div className="hint" id="duration-hint">
                  {order === 1 ? `${minDur} to ${maxDur} s: the first shot is the hook, so it can last at most ${LIMITS.hookMax} s.` : `${minDur} to ${maxDur} s.`}
                  {words > 0 && ` Its voiceover (${words} words) needs at least ${voiceMin} s; shorten the voiceover to go shorter.`}
                </div>
              </div>
              <div>
                <label htmlFor="treatment">Treatment</label>
                <select id="treatment" form="shot-form" name="treatment" defaultValue={s.treatment} disabled={dis}>
                  <option value="animate">AI-animated scene</option>
                  <option value="end_card">AI-animated end card (logo and call to action)</option>
                </select>
              </div>
            </div>
            <div className="field" style={{ marginTop: 18 }}>
              <label htmlFor="background_asset_id">Photo (swap photo)</label>
              <select id="background_asset_id" form="shot-form" name="background_asset_id" defaultValue={s.background_asset_id} disabled={dis}>
                {eligible.map((x) => <option key={x.id} value={x.id}>{x.area?.replace(/_/g, " ")} · {x.subject.slice(0, 24)}</option>)}
              </select>
            </div>
            <hr className="sep" />
            <div className="row small">
              <span className="badge accent">{TREATMENT_BADGE[s.treatment] ?? "AI-animated"}</span>
              <span className="badge">{ROLE_LABEL[s.role] ?? s.role}</span>
              {s.route_flag && <span className="badge warn">{s.route_flag.replace(/_/g, " ")}</span>}
              {attempts > 0 && <span>Render: <span className={badgeClass(s.render_status)}>{s.render_status.replace(/_/g, " ")}</span>{attempts > 1 ? ` · ${attempts} attempts` : ""}</span>}
            </div>
            {d && (
              <details style={{ marginTop: 10 }}>
                <summary className="small">Why this model</summary>
                <div className="small">
                  <div><strong>{modelName(d.model_id)}</strong> ({d.confidence} confidence{d.source !== "claude" ? `, ${d.source}` : ""})</div>
                  <div>{d.reason}</div>
                  {d.fallback.length > 0 && <div className="muted">Fallback: {d.fallback.map(modelName).join(", ")}</div>}
                </div>
              </details>
            )}
          </div>
        </div>
      </div>

      <div className="bottom-bar">
        <span className="small muted"><Icon name="info" size="sm" /> Text edits are free. Saving makes a new storyboard version; nothing is rendered until you approve it in Manual mode.</span>
        {editable && (
          <div className="row">
            <button type="reset" form="shot-form" className="outline"><Icon name="undo" size="sm" /> Reset to original</button>
            <button type="submit" form="shot-form" className="primary"><Icon name="save" size="sm" /> Save shot</button>
          </div>
        )}
      </div>
    </Page>
  );
}
