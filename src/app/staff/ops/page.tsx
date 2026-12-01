import Link from "next/link";
import { globalAutopostAction, gradeAction, revokeAutopostAction, tickNowAction } from "../../actions";
import { Flash } from "@/components/Flash";
import { Submit } from "@/components/Submit";
import { requireSignedIn } from "@/lib/server/auth";
import { q } from "@/lib/server/db";
import { routerAccuracy } from "@/lib/server/pipeline/review";
import { registryMeta } from "@/lib/server/repo";
import { config } from "@/lib/server/config";
import { fmtDate } from "@/lib/server/views";
import { getEmailTransport } from "@/lib/server/email";
import { elevenLabsConfigured } from "@/lib/server/voice/elevenlabs";
import { Page } from "@/components/Page";

export default async function Ops({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  await requireSignedIn();
  const [meta, acc] = await Promise.all([registryMeta(), routerAccuracy()]);
  const flagged = await q<{ id: string; model_id: string | null; reason: string; flag_reason: string; created_at: Date; title: string; grade: string | null }>(
    `SELECT d.*, p.title FROM router_decisions d JOIN storyboard_versions v ON v.id = d.storyboard_version_id JOIN projects p ON p.id = v.project_id
     WHERE d.flagged ORDER BY d.created_at DESC LIMIT 20`,
  );
  const runs = await q<{ id: string; created_at: Date; name: string; setting: string; outcome: string | null; skip_reason: string | null; credits_spent: number; project_id: string | null }>(
    "SELECT r.*, b.name FROM automation_runs r JOIN business_profiles b ON b.id = r.business_id ORDER BY r.created_at DESC LIMIT 30",
  );
  const skipCounts = await q<{ code: string; n: number }>(
    "SELECT split_part(skip_reason, ':', 1) AS code, COUNT(*)::int AS n FROM automation_runs WHERE outcome = 'skipped' GROUP BY 1 ORDER BY 2 DESC",
  );
  const businesses = await q<{ id: string; name: string; automatic_mode_setting: string; autopost_revoked: boolean; paused: boolean }>(
    "SELECT id, name, automatic_mode_setting, autopost_revoked, paused FROM business_profiles ORDER BY created_at DESC LIMIT 50",
  );
  const metrics = await q<{ k: string; v: number | null }>(
    `SELECT 'videos' AS k, COUNT(*)::float AS v FROM final_videos WHERE assembly_status = 'done'
     UNION ALL SELECT 'thumbs_up_rate', AVG(CASE WHEN thumb = 'up' THEN 1.0 ELSE 0 END) FROM video_feedback
     UNION ALL SELECT 'avg_stars', AVG(stars) FROM video_feedback
     UNION ALL SELECT 'tech_fail', COUNT(*)::float FROM check_results WHERE check_name = 'technical' AND NOT passed
     UNION ALL SELECT 'posted', COUNT(*)::float FROM publish_jobs WHERE status = 'published'
     UNION ALL SELECT 'posted_without_ai_flag', COUNT(*)::float FROM publish_jobs WHERE status = 'published' AND NOT is_ai_generated
     UNION ALL SELECT 'revisions_per_approval', AVG(version)::float FROM storyboard_versions WHERE approval_type = 'person'`,
  );
  const m = Object.fromEntries(metrics.map((x) => [x.k, x.v === null ? null : Number(x.v)]));
  const audits = await q<{ actor: string; action: string; record_type: string; record_id: string; created_at: Date }>("SELECT * FROM audit_events ORDER BY created_at DESC LIMIT 25");
  const deliveries = await q<{ id: string; kind: string; status: string; attempt: number; error: string | null; created_at: Date }>(
    "SELECT d.id, n.kind, d.status, d.attempt, d.error, d.created_at FROM notification_deliveries d JOIN notifications n ON n.id = d.notification_id WHERE d.status <> 'sent' ORDER BY d.created_at DESC LIMIT 20",
  );
  return (
    <Page section="team" active="ops" crumbs={["Team"]} title="Ops">
      <Flash searchParams={await searchParams} />
      <div className="card row">
        <span>Modes: AI <strong>{config.aiMode}</strong> · media <strong>live{process.env.HIGGSFIELD_API_KEY ? "" : " (HIGGSFIELD_API_KEY missing)"}</strong> · Instagram <strong>{config.socialMode}</strong></span>
        <form action={tickNowAction}><Submit>Run job tick now</Submit></form>
      </div>
      <div className="grid">
        <div className="card"><h3>Router accuracy (live)</h3><p>{acc.rate === null ? "No grades yet" : `${acc.rate}%`} <span className="muted small">{acc.graded} graded · target 85%</span></p></div>
        <div className="card"><h3>Videos</h3><p>{m.videos ?? 0} delivered · {m.posted ?? 0} posted</p></div>
        <div className="card"><h3>Feedback</h3><p>{m.thumbs_up_rate === null ? "-" : `${Math.round((m.thumbs_up_rate ?? 0) * 100)}% thumbs up`} · {m.avg_stars === null ? "-" : `${(m.avg_stars ?? 0).toFixed(2)}★`}</p></div>
        <div className="card"><h3>Safety</h3><p>{m.posted_without_ai_flag ?? 0} posts without the AI flag · {m.tech_fail ?? 0} technical check failures</p></div>
        <div className="card"><h3>Revisions</h3><p>{m.revisions_per_approval === null ? "-" : (m.revisions_per_approval ?? 0).toFixed(2)} versions per approval</p></div>
      </div>

      <h2>Auto-post switches</h2>
      <form action={globalAutopostAction} className="card row">
        <input type="hidden" name="enabled" value={meta.autopost_global_enabled ? "false" : "true"} />
        <span>Auto-post is <strong>{meta.autopost_global_enabled ? "on" : "off"}</strong> globally. While off, every run is treated as Review first.</span>
        <Submit className={meta.autopost_global_enabled ? "danger" : "primary"}>{meta.autopost_global_enabled ? "Switch off globally" : "Switch on globally"}</Submit>
      </form>
      <div className="card">
        <table>
          <thead><tr><th>Business</th><th>Setting</th><th>Auto-post</th><th></th></tr></thead>
          <tbody>{businesses.map((b) => (
            <tr key={b.id}>
              <td>{b.name || "(unnamed)"}{b.paused && <span className="badge warn"> paused</span>}</td>
              <td>{b.automatic_mode_setting.replace(/_/g, " ")}</td>
              <td>{b.autopost_revoked ? <span className="badge bad">revoked</span> : "allowed"}</td>
              <td><form action={revokeAutopostAction}><input type="hidden" name="business_id" value={b.id} /><input type="hidden" name="revoked" value={b.autopost_revoked ? "false" : "true"} /><Submit>{b.autopost_revoked ? "Restore Auto-post" : "Revoke Auto-post"}</Submit></form></td>
            </tr>
          ))}</tbody>
        </table>
      </div>

      <h2>Flagged router decisions</h2>
      <div className="card">
        {flagged.length === 0 ? <p className="muted">None.</p> : (
          <table><tbody>{flagged.map((d) => (
            <tr key={d.id}>
              <td className="small">{fmtDate(d.created_at)}</td><td>{d.title}</td><td>{d.model_id ?? "no model"}</td><td className="small">{d.flag_reason}<div className="muted">{d.reason}</div></td>
              <td>{d.grade ?? (
                <div className="row">
                  <form action={gradeAction}><input type="hidden" name="decision_id" value={d.id} /><input type="hidden" name="grade" value="agree" /><input type="hidden" name="back" value="/staff/ops" /><Submit>Agree</Submit></form>
                  <form action={gradeAction}><input type="hidden" name="decision_id" value={d.id} /><input type="hidden" name="grade" value="disagree" /><input type="hidden" name="back" value="/staff/ops" /><Submit>Disagree</Submit></form>
                </div>
              )}</td>
            </tr>
          ))}</tbody></table>
        )}
      </div>

      <h2>Automatic runs</h2>
      <p className="small muted">Skipped by reason: {skipCounts.map((s) => `${s.code} ${s.n}`).join(" · ") || "none"}</p>
      <div className="card">
        <table>
          <thead><tr><th>When</th><th>Business</th><th>Setting</th><th>Outcome</th></tr></thead>
          <tbody>{runs.map((r) => (
            <tr key={r.id}><td className="small">{fmtDate(r.created_at)}</td><td>{r.name}</td><td>{r.setting}</td><td>{r.outcome ?? "in progress"}{r.skip_reason && <div className="small muted">{r.skip_reason}</div>}</td></tr>
          ))}</tbody>
        </table>
      </div>

      <h2>Email alerts</h2>
      <div className="card small stack">
        <div>Provider: {getEmailTransport() ? <span className="badge good">Resend connected</span> : <span className="badge warn">not configured (RESEND_API_KEY)</span>} · Voice: {elevenLabsConfigured() ? <span className="badge good">ElevenLabs connected</span> : <span className="badge warn">built-in voice only (ELEVENLABS_API_KEY)</span>}</div>
        {deliveries.length === 0 ? <p className="muted">No failed or skipped emails.</p> : (
          <table>
            <thead><tr><th>When</th><th>Alert</th><th>Status</th><th>Attempt</th><th>Detail</th></tr></thead>
            <tbody>
              {deliveries.map((d) => (
                <tr key={d.id}><td>{fmtDate(d.created_at)}</td><td>{d.kind.replace(/_/g, " ")}</td><td><span className={d.status === "failed" ? "badge bad" : "badge"}>{d.status}</span></td><td>{d.attempt}</td><td>{d.error}</td></tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <h2>Audit log</h2>
      <div className="card"><table><tbody>{audits.map((a, i) => (
        <tr key={i} className="small"><td>{fmtDate(a.created_at)}</td><td>{a.actor}</td><td>{a.action}</td><td>{a.record_type}:{a.record_id.slice(0, 18)}</td></tr>
      ))}</tbody></table></div>
      <p className="small muted"><Link href="/staff/review">Back to the review tab</Link></p>
    </Page>
  );
}
