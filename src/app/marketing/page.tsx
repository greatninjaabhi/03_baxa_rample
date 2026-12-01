import Link from "next/link";
import { advanceNowAction, disconnectAction, endSteerAction, makeVideoNowAction, pauseAction, runNowAction, saveAlertsAction, saveAutomationAction, steerAction } from "../actions";
import { defaultSlots, effectiveSlots, SLOT_WEEKDAYS, ASAP } from "@/lib/core/schedule";
import { cadenceText } from "@/lib/server/pipeline/automation";
import { EMAIL_GROUP_LABEL, type EmailGroup } from "@/lib/server/pipeline/notify";
import { weekStatus, type StatusLine } from "@/lib/server/pipeline/status";
import { Flash } from "@/components/Flash";
import { Submit } from "@/components/Submit";
import { requireUser } from "@/lib/server/auth";
import { q, todayIso } from "@/lib/server/db";
import { activeSteer, getBusiness, liveConnection, registryMeta } from "@/lib/server/repo";
import { config } from "@/lib/server/config";
import { badgeClass, fmtDate, STATUS_LABEL } from "@/lib/server/views";
import { Page } from "@/components/Page";

// Run-now generates the idea and storyboard in the request, which can take a minute or two.
export const maxDuration = 300;

const TIMEZONES: [string, string][] = [
  ["America/New_York", "Eastern (New York)"],
  ["America/Chicago", "Central (Chicago, Austin)"],
  ["America/Denver", "Mountain (Denver)"],
  ["America/Phoenix", "Arizona (Phoenix)"],
  ["America/Los_Angeles", "Pacific (Los Angeles)"],
  ["America/Anchorage", "Alaska"],
  ["Pacific/Honolulu", "Hawaii"],
];
const DAY_NAME: Record<string, string> = { mon: "Monday", tue: "Tuesday", wed: "Wednesday", thu: "Thursday", fri: "Friday", sat: "Saturday", sun: "Sunday" };

function StatusRow({ label, line }: { label: string; line: StatusLine }) {
  const cls = line.tone === "good" ? "badge good" : line.tone === "bad" ? "badge bad" : line.tone === "warn" ? "badge warn" : "badge";
  return (
    <div className="row">
      <span className={cls} style={{ minWidth: 110, textAlign: "center" }}>{label}</span>
      <span>{line.text}</span>
      {line.link && <Link href={line.link}>{line.linkLabel ?? "Open"}</Link>}
    </div>
  );
}

export default async function Marketing({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const { businessId } = await requireUser();
  const [b, conn, steer, meta, status] = await Promise.all([getBusiness(businessId), liveConnection(businessId), activeSteer(businessId), registryMeta(), weekStatus(businessId)]);
  const slots = effectiveSlots(b.post_slots, b.weekly_video_cap);
  const slotRows = slots.length ? slots : defaultSlots(b.weekly_video_cap);
  const asap = b.post_slots === ASAP;
  const prefs = { approvals: true, problems: true, posted: true, ...(b.notify_prefs ?? {}) } as Record<EmailGroup, boolean>;
  const hasRun = (await q("SELECT 1 FROM automation_runs WHERE business_id = $1 AND project_id IS NOT NULL LIMIT 1", [businessId])).length > 0;
  const runs = await q<{ id: string; created_at: Date; setting: string; outcome: string | null; skip_reason: string | null; credits_spent: number; project_id: string | null; status: string }>(
    "SELECT * FROM automation_runs WHERE business_id = $1 ORDER BY created_at DESC LIMIT 15",
    [businessId],
  );
  const autopostLocked = b.autopost_revoked || !meta.autopost_global_enabled;
  const today = todayIso();
  const connected = conn?.status === "connected";
  const test = config.preProduction;
  return (
    <Page section="marketing" active="automatic" crumbs={["Marketing"]} title="Automatic Mode">
      <p className="muted">Rample proposes, builds, and (if you choose) posts videos on a schedule. It is off until you opt in.</p>
      <Flash searchParams={await searchParams} />
      {test && (
        <div className="alert warn">
          <strong>Pre-production test mode.</strong> Automatic Mode needs nothing extra to test: no Instagram linking{config.socialMode === "mock" ? " (a demo connection is used; nothing is posted to a real account)" : ""}, no consent box, and no weekly cap or 24-hour gap. Pick a setting, save, then use <a href="#test">Run an automatic video now</a> as often as you like.
        </div>
      )}

      <section className="card stack" aria-labelledby="this-week">
        <h3 id="this-week">This week</h3>
        <StatusRow label="Next video" line={status.next} />
        {status.last && <StatusRow label="Last run" line={status.last} />}
        {status.waiting && <StatusRow label="Waiting for you" line={status.waiting} />}
        {status.email && <StatusRow label="Alerts" line={status.email} />}
        <p className="small muted">{b.automatic_mode_setting === "off" ? "Turn on Review first or Auto-post below to plan videos." : status.schedule}</p>
        {b.automatic_mode_setting !== "off" && !test && (
          <form action={makeVideoNowAction} className="row">
            <Submit confirm="Make a video now? It runs every check, spends real render credits, and posts at the next posting time.">{hasRun ? "Make a video now" : "Make my first video now"}</Submit>
            <span className="small muted">Otherwise the first video is planned for the next posting time.</span>
          </form>
        )}
      </section>

      <div className="card stack">
        <h3>Instagram</h3>
        {conn ? (
          <div className="row">
            <span className={badgeClass(conn.status)}>{conn.status === "connected" ? "Connected" : "Needs reconnect"}</span>
            <span>@{conn.username}</span>
            <a className="btn" href="/api/instagram/connect">Reconnect</a>
            <form action={disconnectAction}><Submit className="danger" confirm="Disconnect Instagram? Automatic Mode will pause and waiting posts will be held.">Disconnect</Submit></form>
          </div>
        ) : (
          <div className="stack">
            <p className="small">Publishing works with Instagram professional (Business or Creator) accounts only. If your Instagram is linked to a Facebook Page, complete Page Publishing Authorization in Meta Business settings first so posts are not blocked.</p>
            <div><a className="btn primary" href="/api/instagram/connect">Connect Instagram</a>{config.socialMode === "mock" && <span className="small muted"> (demo mode: no real account is contacted)</span>}</div>
          </div>
        )}
        <p className="small muted">Your Instagram token is encrypted on our servers and is never shown in the browser or given to the AI.</p>
      </div>

      <form action={saveAutomationAction} className="card stack">
        <h3>Setting</h3>
        <label className="row" style={{ fontWeight: 400 }}><input type="radio" name="setting" value="off" defaultChecked={b.automatic_mode_setting === "off"} /> <strong>Off</strong></label>
        <label className="row" style={{ fontWeight: 400 }}><input type="radio" name="setting" value="review_first" defaultChecked={b.automatic_mode_setting === "review_first"} /> <strong>Review first</strong> · finished videos wait in your suite for your thumbs up before they post.</label>
        <label className="row" style={{ fontWeight: 400, opacity: autopostLocked ? 0.6 : 1 }}>
          <input type="radio" name="setting" value="auto_post" defaultChecked={b.automatic_mode_setting === "auto_post"} disabled={autopostLocked} /> <strong>Auto-post</strong> · each video posts automatically once it passes its checks, and you are notified. Only a video with a major problem stops and waits in the Review tab.
          {autopostLocked && <span className="badge">locked</span>}
        </label>
        {b.autopost_revoked && <p className="small">Auto-post has been switched off for your account by Rample.</p>}
        {!b.autopost_revoked && !meta.autopost_global_enabled && <p className="small">Auto-post is temporarily switched off for everyone by Rample.</p>}
        {test ? <input type="hidden" name="weekly_cap" value={String(b.weekly_video_cap)} /> : (
          <div style={{ maxWidth: 260 }}>
            <label htmlFor="weekly_cap">Maximum videos per week</label>
            <select id="weekly_cap" name="weekly_cap" defaultValue={String(b.weekly_video_cap)}>
              {[1, 2, 3].map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </div>
        )}
        {!test && <div className="card" style={{ background: "var(--surface-2)" }}>
          <strong>Consent</strong>
          <ul className="small">
            <li>Rample will make scheduled videos on your behalf with top AI video models, including videos you or a reviewer later reject.</li>
            <li>In Auto-post, Rample will publish AI-generated videos publicly on your Instagram account without asking you first. You are notified after each post.</li>
            <li>Every post carries Instagram&apos;s AI-generated label.</li>
          </ul>
          <label className="row"><input type="checkbox" name="consent" /> I understand and agree.</label>
        </div>}
        <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
          <legend><strong>When videos post</strong></legend>
          <div style={{ maxWidth: 320 }}>
            <label htmlFor="timezone">Time zone</label>
            <select id="timezone" name="timezone" defaultValue={b.timezone}>
              {TIMEZONES.map(([tz, label]) => <option key={tz} value={tz}>{label}</option>)}
              {!TIMEZONES.some(([tz]) => tz === b.timezone) && <option value={b.timezone}>{b.timezone}</option>}
            </select>
          </div>
          <div className="stack small">
            {slotRows.map((slot, i) => (
              <div key={i} className="row">
                <span style={{ minWidth: 70 }}>Video {i + 1}</span>
                <select name={`slot_day_${i}`} defaultValue={slot.weekday} aria-label={`Video ${i + 1} day`}>
                  {SLOT_WEEKDAYS.map((d) => <option key={d} value={d}>{DAY_NAME[d]}</option>)}
                </select>
                <input type="time" name={`slot_time_${i}`} defaultValue={slot.time} aria-label={`Video ${i + 1} time`} />
              </div>
            ))}
            <span className="muted">One posting time per video per week. If you change the weekly limit, save once to get the default times for the new limit, then adjust them. Each video is started a few hours ahead so it is ready on time.</span>
          </div>
          <label className="row" style={{ fontWeight: 400 }}><input type="checkbox" name="asap" defaultChecked={asap} /> Post each video as soon as it is ready instead (runs happen {cadenceText(b.weekly_video_cap)})</label>
          <label className="row" style={{ fontWeight: 400 }}><input type="checkbox" name="plan_approval" defaultChecked={b.plan_approval_required} /> Approve the plan first: stop after the storyboard (no render credits) until I approve it</label>
        </fieldset>
        <p className="small muted">{test ? "Changes apply to the next run, not to videos already rendering." : "Changes apply from the next scheduled run. Turning Automatic Mode off stops videos in progress from posting; switching to Review first holds them for your thumbs up."}</p>
        <Submit className="primary">Save</Submit>
      </form>

      <form action={saveAlertsAction} className="card stack" id="alerts">
        <h3>Email alerts</h3>
        <p className="small muted">Review first only works if you notice a video is waiting. Rample emails you when something needs you. Links open Rample; you need to sign in.</p>
        <div style={{ maxWidth: 360 }}>
          <label htmlFor="notify_email">Send alerts to</label>
          <input id="notify_email" name="notify_email" type="email" defaultValue={b.notify_email} placeholder="you@yourbusiness.com" />
        </div>
        {(Object.keys(EMAIL_GROUP_LABEL) as EmailGroup[]).map((g) => (
          <label key={g} className="row" style={{ fontWeight: 400 }}><input type="checkbox" name={`pref_${g}`} defaultChecked={prefs[g] !== false} /> {EMAIL_GROUP_LABEL[g]}</label>
        ))}
        <p className="small muted">At most one email per kind of alert per day.</p>
        <Submit>Save alerts</Submit>
      </form>

      {b.automatic_mode_setting !== "off" && (
        <form action={pauseAction} className="card row">
          <input type="hidden" name="paused" value={b.paused ? "false" : "true"} />
          <span>{b.paused ? "Automatic Mode is paused. Nothing new runs and queued posts are held." : "Automatic Mode is running."}</span>
          <Submit>{b.paused ? "Resume" : "Pause"}</Submit>
        </form>
      )}

      {test && (
        <>
          <h2 id="test">Test Automatic Mode now</h2>
          <div className="card stack">
            <p className="small muted">
              {b.automatic_mode_setting === "off"
                ? "Choose Review first or Auto-post above and save, then run."
                : `Runs the full automatic flow right away with your current setting (${b.automatic_mode_setting.replace(/_/g, " ")}): idea, storyboard, render, assembly, then ${b.automatic_mode_setting === "auto_post" ? "posting" : "your thumbs up in the Content Studio"}. Run it as many times as you like.`}
            </p>
            <div className="row">
              <form action={runNowAction}><Submit className="primary">Run an automatic video now</Submit></form>
              <form action={advanceNowAction}><Submit>Advance now</Submit></form>
            </div>
            <p className="small muted">Rendering and posting continue in the background. Advance now moves queued work forward immediately instead of waiting for the next scheduled tick.</p>
          </div>
        </>
      )}

      <h2 id="steer">Steer</h2>
      <div className="card stack">
        <p className="small muted">Point scheduled videos and Suggest ideas at a topic for a while. Prices, discounts, and dates still come only from your active promotions.</p>
        {steer ? (
          <div className="row">
            <span>Active: <strong>{steer.direction}</strong> until {steer.end_date}</span>
            <form action={endSteerAction}><Submit>End now</Submit></form>
          </div>
        ) : (
          <form action={steerAction} className="stack">
            <div><label htmlFor="direction">What should videos talk about?</label><input id="direction" name="direction" type="text" placeholder="our back-to-school sale" maxLength={300} required /></div>
            <div className="two">
              <div><label htmlFor="start_date">Start</label><input id="start_date" name="start_date" type="date" defaultValue={today} /></div>
              <div><label htmlFor="weeks">For how many weeks</label><input id="weeks" name="weeks" type="number" min={1} max={12} defaultValue={2} /></div>
            </div>
            <Submit>Set steer</Submit>
          </form>
        )}
      </div>

      <h2>Recent automatic runs</h2>
      <div className="card">
        {runs.length === 0 ? <p className="muted">No runs yet.</p> : (
          <table>
            <thead><tr><th>When</th><th>Setting</th><th>Outcome</th><th></th></tr></thead>
            <tbody>
              {runs.map((r) => (
                <tr key={r.id}>
                  <td className="small">{fmtDate(r.created_at)}</td>
                  <td>{r.setting.replace(/_/g, " ")}</td>
                  <td><span className={badgeClass(r.outcome ?? "pending")}>{r.outcome ? (STATUS_LABEL[r.outcome] ?? r.outcome.replace(/_/g, " ")) : "in progress"}</span>{r.skip_reason && <div className="small muted">{r.skip_reason}</div>}</td>
                  <td>{r.project_id && <Link href={`/projects/${r.project_id}`}>Open</Link>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <h2>AI disclosure</h2>
      <div className="card small">
        <p>Instagram: Rample sets the AI-generated label on every post it publishes. If you post a downloaded video yourself, turn on Instagram&apos;s “AI label” option when you share it.</p>
        <p>TikTok (posting from Rample is not available yet): if you upload a video yourself, turn on TikTok&apos;s “AI-generated content” setting. TikTok may restrict logos and promotional text in some uploads; check its content sharing guidelines.</p>
      </div>
    </Page>
  );
}
