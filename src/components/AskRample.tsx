import { ChipFill } from "./ChipFill";
import { Form } from "./Form";
import { Icon } from "./Icon";
import { Submit } from "./Submit";
import { PausedNote } from "./Progress";
import type { PendingEdit } from "@/lib/server/pipeline/editor";

const usd = (n: number) => `$${n.toFixed(2)}`;
const label = (x: string) => x.replace(/_/g, " ");
function describePlanMusic(m: NonNullable<PendingEdit["plan"]["music"]>): string {
  if (m.mode === "none") return "no music";
  const bits = [
    m.new_track && `a brand-new ${m.mood ?? ""} track made for this video`.replace("  ", " "),
    !m.new_track && m.mode === "track" && "the track you named",
    !m.new_track && m.mood && `${m.mood} music`,
    m.volume && `${m.volume} volume`,
    m.duck === true && "softer while someone talks",
    m.duck === false && "same volume under the voice",
  ].filter(Boolean);
  return bits.join(", ") || "changed as you asked";
}

/**
 * "Want to change something?": the owner types a change in plain words, Rample shows
 * exactly what it will do (and any cost), then the owner applies or discards it.
 * Used on the video page and in the Advanced editor; only what changes is redone.
 */
export function AskRample({ projectId, pending, off, back, simple, paused }: { projectId: string; pending: PendingEdit | null; off: boolean; back: string; simple?: boolean; paused?: boolean }) {
  const boxId = simple ? "instruction-simple" : "instruction";
  return (
    <section className="card stack ask-box" id="ask">
      <div className="card-head" style={{ marginBottom: 0 }}>
        <h3 style={simple ? { fontSize: 22 } : undefined}>{simple ? "Want to change something?" : "Ask Rample"}</h3>
        <span className="pill-ai"><Icon name="sparkle" size="sm" /> AI</span>
      </div>
      {paused && <PausedNote />}
      {pending ? (
        <div className="stack">
          <div className="small muted">You asked: “{pending.instruction}”</div>
          <p style={{ margin: 0 }}><strong>{pending.plan.summary}</strong></p>
          {pending.plan.cannot_do && <div className="alert warn small">{pending.plan.cannot_do}</div>}
          <ul className="small plan-list">
            {pending.plan.voice_mode && <li>Voiceover: {pending.plan.voice_mode === "continuous" ? "one voiceover across the whole video" : "a separate line for each scene"}</li>}
            {pending.plan.voice && <li>Voice: {[pending.plan.voice.voice_id && "a different voice", pending.plan.voice.style && `${pending.plan.voice.style} mood`, pending.plan.voice.speed && `${pending.plan.voice.speed} pace`].filter(Boolean).join(", ")} <span className="muted">(the voiceover is read again; no scene is re-made)</span></li>}
            {pending.plan.music && <li>Music: {describePlanMusic(pending.plan.music)}</li>}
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
                  c.background_asset_id !== null && "uses a different photo",
                  c.redo && "a fresh take",
                ].filter(Boolean).join("; ")}
              </li>
            ))}
          </ul>
          <div className="small">
            {pending.rerender.length
              ? <>Re-makes {pending.rerender.map((r) => `scene ${r.scene_order} (about ${usd(r.cost)})`).join(", ")}. Every other scene is kept.</>
              : <>No scene is re-made, so this costs no video credits.</>}
          </div>
          <div className="row">
            <Form action="editorApplyPlanAction">
              <input type="hidden" name="project_id" value={projectId} />
              <input type="hidden" name="back" value={back} />
              <Submit className="primary lg" disabled={off} confirm={pending.rerender.length ? `Make this change? It re-makes ${pending.rerender.length} scene(s), about ${usd(pending.rerender.reduce((t, r) => t + r.cost, 0))}.` : undefined}>Make this change</Submit>
            </Form>
            <Form action="editorDiscardPlanAction">
              <input type="hidden" name="project_id" value={projectId} />
              <input type="hidden" name="back" value={back} />
              <Submit className="ghost" disabled={off}>Never mind</Submit>
            </Form>
          </div>
        </div>
      ) : (
        <Form action="editorAskAction" className="stack">
          <input type="hidden" name="project_id" value={projectId} />
          <input type="hidden" name="back" value={back} />
          <label htmlFor={boxId} className="muted" style={{ fontWeight: 400 }}>
            Type it the way you would tell a person, for example “make the words bigger” or “say Walk-ins welcome at the end”. Rample shows you the change and any cost before doing it.
          </label>
          <fieldset disabled={off} className="stack plain">
            <textarea id={boxId} name="instruction" maxLength={600} required placeholder="What should change?" />
            {simple && <ChipFill target={boxId} chips={["Bigger words", "A woman's voice", "More excited voice", "Calmer music", "Make a new song", "Show the price", "Redo scene 2"]} />}
            <div className="row"><Submit className="primary lg"><Icon name="send" size="sm" /> Show me the change</Submit></div>
          </fieldset>
        </Form>
      )}
    </section>
  );
}
