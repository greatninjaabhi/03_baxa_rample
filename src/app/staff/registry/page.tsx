import { evaluationAction, pinAction, toggleModelAction } from "../../actions";
import { Flash } from "@/components/Flash";
import { Submit } from "@/components/Submit";
import { ROUTER_TAGS, SHOT_TYPES } from "@/lib/core/vocab";
import { requireSignedIn } from "@/lib/server/auth";
import { q, todayIso } from "@/lib/server/db";
import { getPins, getRegistry, registryMeta } from "@/lib/server/repo";
import { qaStats } from "@/lib/server/pipeline/qa";

function durations(m: { allowed_durations: number[]; min_duration: number; max_duration: number }) {
  return m.allowed_durations.length ? `${m.allowed_durations.join(" / ")} s` : `${Number(m.min_duration)} to ${Number(m.max_duration)} s`;
}

export default async function Registry({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  await requireSignedIn();
  const sp = await searchParams;
  const [models, pins, meta, qa] = await Promise.all([getRegistry(), getPins(), registryMeta(), qaStats()]);
  const today = todayIso();
  const active = models.filter((m) => m.enabled && m.status !== "not_usable");
  const name = (id: string | null) => models.find((m) => m.model_id === id)?.display_name ?? id ?? "";
  const feedbackByModel = await q<{ model_id: string; shot_type: string; videos: number; ups: number; downs: number; avg_stars: number | null; reasons: string[] }>(
    `SELECT s.model_id, s.shot_type, COUNT(DISTINCT fb.id)::int AS videos, COUNT(DISTINCT fb.id) FILTER (WHERE fb.thumb = 'up')::int AS ups,
       COUNT(DISTINCT fb.id) FILTER (WHERE fb.thumb = 'down')::int AS downs, ROUND(AVG(fb.stars)::numeric, 2) AS avg_stars,
       ARRAY_REMOVE(ARRAY_AGG(DISTINCT fb.reason), NULL) AS reasons
     FROM video_feedback fb JOIN final_videos f ON f.id = fb.final_video_id JOIN scenes s ON s.storyboard_version_id = f.storyboard_version_id
     WHERE s.treatment = 'animate' AND s.model_id IS NOT NULL GROUP BY s.model_id, s.shot_type ORDER BY downs DESC, videos DESC LIMIT 30`,
  );

  return (
    <>
      <h1>Model registry</h1>
      <p className="muted">
        Every scene of every video is an AI-animated clip from one of these top models. For each scene, Claude picks the model that will give the
        best-looking result for that exact shot. <strong>Cost is never a factor</strong>; only quality is. There are no still photos or zoom effects.
      </p>
      <Flash searchParams={sp} />
      {active.length === 0 && <div className="alert error">No model is enabled, so no scene can be rendered. Enable at least one model below.</div>}

      <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))" }}>
        {models.map((m) => (
          <div key={m.model_id} className="card stack">
            <div className="row" style={{ justifyContent: "space-between" }}>
              <h2 style={{ margin: 0 }}>{m.display_name}</h2>
              {m.enabled && m.status !== "not_usable" ? <span className="badge good">active</span> : <span className="badge bad">off</span>}
            </div>
            <p style={{ margin: 0 }}>{m.pros}</p>
            <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
              {m.best_for.map((t) => <span key={t} className="badge accent">{t}</span>)}
            </div>
            {m.cons && <p className="small muted" style={{ margin: 0 }}>Watch for: {m.cons}</p>}
            <table className="small">
              <tbody>
                <tr><td className="muted">Clip length</td><td>{durations(m)}</td></tr>
                <tr><td className="muted">Output</td><td>{m.resolution}, {m.aspect_ratios.join(", ")}, from the scene&apos;s photo</td></tr>
                <tr><td className="muted">API</td><td><code>{m.provider}{m.endpoint}</code></td></tr>
                <tr><td className="muted">Evaluated</td><td>{m.evaluated_on ? `${m.evaluated_on}${m.evaluator ? ` by ${m.evaluator}` : ""}` : "not yet"}</td></tr>
              </tbody>
            </table>
            <form action={toggleModelAction}>
              <input type="hidden" name="model_id" value={m.model_id} />
              <input type="hidden" name="enabled" value={m.enabled ? "false" : "true"} />
              <Submit className={m.enabled ? "danger" : "primary"}>{m.enabled ? "Turn off" : "Turn on"}</Submit>
            </form>
            <details>
              <summary className="small">Edit routing notes</summary>
              <form action={evaluationAction} className="stack small" style={{ marginTop: 6 }}>
                <input type="hidden" name="model_id" value={m.model_id} />
                <label>Status
                  <select name="status" defaultValue={m.status}>
                    <option value="usable">usable</option><option value="usable_with_caveats">usable with caveats</option><option value="not_usable">not usable</option>
                  </select>
                </label>
                <label>Status note<input type="text" name="status_reason" defaultValue={m.status_reason} /></label>
                <label>Strengths<textarea name="pros" defaultValue={m.pros} /></label>
                <label>Watch for<textarea name="cons" defaultValue={m.cons} /></label>
                <label>Best for (comma separated: {ROUTER_TAGS.join(", ")})<input type="text" name="best_for" defaultValue={m.best_for.join(", ")} /></label>
                <label>Avoid for<input type="text" name="avoid_for" defaultValue={m.avoid_for.join(", ")} /></label>
                <label>Prompt guidelines<textarea name="prompt_guidelines" defaultValue={m.prompt_guidelines} /></label>
                <label>Evidence links (comma separated)<input type="text" name="evidence_links" /></label>
                <label>Test scene scores, one per line: scene, fidelity, realism, motion, artifacts<textarea name="test_scores" placeholder={"1, 5, 4, 4, 4\n2, 5, 5, 4, 5"} /></label>
                <div className="two"><label>Evaluator<input type="text" name="evaluator" /></label><label>Date<input type="date" name="evaluated_on" defaultValue={today} /></label></div>
                <Submit>Save</Submit>
              </form>
            </details>
          </div>
        ))}
      </div>

      <h2>How a model is chosen for each scene</h2>
      <div className="card small">
        <ol style={{ margin: 0 }}>
          <li>Only active models above are considered. Each must animate from the scene&apos;s photo in 9:16 and cover the scene&apos;s length.</li>
          <li>Claude matches the shot (hands, faces, products, interiors, light, camera moves) to each model&apos;s strengths and picks the one that will look best.</li>
          <li>Claude rewrites the motion prompt for that model&apos;s guidelines. Another model is kept as a fallback if a render fails.</li>
          <li>Price and speed are ignored completely. Registry version {meta.global_version}.</li>
        </ol>
      </div>

      <h2 id="pins">Always use a model for a shot type (optional)</h2>
      <div className="card stack">
        <p className="small muted">A pin skips Claude for that shot type and always uses the chosen model. Leave this empty to let Claude pick the best model per scene.</p>
        <ul className="small">{pins.length === 0 ? <li>No pins. Claude picks per scene.</li> : pins.map((p) => <li key={p.shot_type}>{p.shot_type.replace(/_/g, " ")} → {name(p.model_id)}{p.fallback_model_id ? ` (fallback ${name(p.fallback_model_id)})` : ""}</li>)}</ul>
        <form action={pinAction} className="row" style={{ flexWrap: "wrap" }}>
          <select name="shot_type">{SHOT_TYPES.map((s) => <option key={s} value={s}>{s.replace(/_/g, " ")}</option>)}</select>
          <select name="model_id"><option value="">(no pin: Claude picks)</option>{active.map((m) => <option key={m.model_id} value={m.model_id}>{m.display_name}</option>)}</select>
          <select name="fallback_model_id"><option value="">(automatic fallback)</option>{active.map((m) => <option key={m.model_id} value={m.model_id}>{m.display_name}</option>)}</select>
          <Submit>Save</Submit>
        </form>
      </div>

      <h2>Visual check by model and shot type</h2>
      <div className="card small">
        {qa.length === 0 ? <p className="muted">No visual checks yet. Every automatic video's clips are scored before assembly.</p> : (
          <table>
            <thead><tr><th>Model</th><th>Shot type</th><th>Clips checked</th><th>Average fidelity</th><th>Failed</th><th>Borderline</th></tr></thead>
            <tbody>
              {qa.map((r) => <tr key={`${r.model_id}-${r.shot_type}`}><td>{name(r.model_id)}</td><td>{r.shot_type?.replace(/_/g, " ")}</td><td>{r.checks}</td><td>{Number(r.avg_fidelity).toFixed(2)} / 5</td><td>{r.fails}</td><td>{r.borderline}</td></tr>)}
            </tbody>
          </table>
        )}
      </div>

      <h2>Owner feedback by model and shot type</h2>
      <div className="card">
        {feedbackByModel.length === 0 ? <p className="muted">No feedback yet.</p> : (
          <table>
            <thead><tr><th>Model</th><th>Shot</th><th>Videos</th><th>👍</th><th>👎</th><th>Avg stars</th><th>Thumbs-down reasons</th></tr></thead>
            <tbody>{feedbackByModel.map((r, i) => (
              <tr key={i}><td>{name(r.model_id)}</td><td>{r.shot_type.replace(/_/g, " ")}</td><td>{r.videos}</td><td>{r.ups}</td><td>{r.downs}</td><td>{r.avg_stars ?? "-"}</td><td className="small">{r.reasons.join(" | ")}</td></tr>
            ))}</tbody>
          </table>
        )}
      </div>
    </>
  );
}
