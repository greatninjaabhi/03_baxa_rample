import { MusicSettingsCard } from "@/components/MusicSettingsCard";
import Link from "next/link";
import { defaultSlots, effectiveSlots, SLOT_WEEKDAYS, ASAP } from "@/lib/core/schedule";
import { consentCovers } from "@/lib/core/automation-rules";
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
import { Form } from "@/components/Form";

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
      <span className={cls} style={{ minWidth: 130, justifyContent: "center" }}>{label}</span>
      <span>{line.text}</span>
      {line.link && <Link href={line.link}>{line.linkLabel ?? "Open"}</Link>}
    </div>
  );
}

/** Auto-posting: three questions up front; every other setting one tap away. */
export default async function AutoPosting({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const { businessId } = await requireUser();
  const [b, conn, steer, meta, status] = await Promise.all([getBusiness(businessId), liveConnection(businessId), activeSteer(businessId), registryMeta(), weekStatus(businessId)]);
  const slots = effectiveSlots(b.post_slots, b.weekly_video_cap);
  const slotRows = slots.length ? slots : defaultSlots(b.weekly_video_cap);
  const asap = b.post_slots === ASAP;
  const prefs = { approvals: true, problems: true, posted: true, ...(b.notify_prefs ?? {}) } as Record<EmailGroup, boolean>;
  const hasRun = (await q("SELECT 1 FROM automation_runs WHERE business_id = $1 AND project_id IS NOT NULL LIMIT 1", [businessId])).length > 0;
  const runs = await q<{ id: string; created_at: Date; setting: string; outcome: string | null; skip_reason: string | null; project_id: string | null }>(
    "SELECT * FROM automation_runs WHERE business_id = $1 ORDER BY created_at DESC LIMIT 15",
    [businessId],
  );
  const autopostLocked = b.autopost_revoked || !meta.autopost_global_enabled;
  const today = todayIso();
  const test = config.preProduction;
  const on = b.automatic_mode_setting !== "off";
  const needsConsent = !test && !consentCovers(b.auto_consent_setting, "auto_post");

  return (
    <Page title="Auto-posting" intro="Rample makes videos for you every week, so your Instagram never goes quiet. It stays off until you turn it on.">
      <div className="center">
        <Flash searchParams={await searchParams} />
        {test && (
          <div className="alert info small">
            <strong>Test mode.</strong> Nothing extra is needed to try auto-posting{config.socialMode === "mock" ? " (a demo Instagram connection is used; nothing reaches a real account)" : ""}. Save a setting, then use <a href="#test">Try it now</a> at the bottom as often as you like.
          </div>
        )}

        <section className="card stack" aria-labelledby="this-week">
          <div className="row spread">
            <h3 id="this-week" style={{ margin: 0 }}>This week</h3>
            <span className={on && !b.paused ? "badge good" : b.paused ? "badge warn" : "badge"}>{!on ? "Off" : b.paused ? "Paused" : "On"}</span>
          </div>
          <StatusRow label="Next video" line={status.next} />
          {status.last && <StatusRow label="Last video" line={status.last} />}
          {status.waiting && <StatusRow label="Waiting for you" line={status.waiting} />}
          {status.email && <StatusRow label="Emails" line={status.email} />}
          {on && <p className="small muted" style={{ margin: 0 }}>{status.schedule}</p>}
          {on && !test && (
            <Form action="makeVideoNowAction" className="row">
              <Submit confirm="Make a video now? It runs every check, uses real video credits, and posts at the next posting time.">{hasRun ? "Make a video now" : "Make my first video now"}</Submit>
              <span className="small muted">Otherwise the next one starts before the next posting time.</span>
            </Form>
          )}
        </section>

        <Form action="saveAutomationAction">
          <section className="card">
            <div className="q"><span className="stepnum">1</span>How should auto-posting work?</div>
            <div className="opts">
              <label className="opt">
                <input type="radio" name="setting" value="off" defaultChecked={b.automatic_mode_setting === "off"} />
                <div><strong>Off</strong><span className="muted">Rample only makes videos when you ask.</span></div>
              </label>
              <label className="opt">
                <input type="radio" name="setting" value="review_first" defaultChecked={b.automatic_mode_setting === "review_first"} />
                <div><strong>Ask me first</strong><span className="muted">Rample makes each video and waits for your OK before it posts.</span></div>
              </label>
              <label className="opt" style={autopostLocked ? { opacity: 0.6 } : undefined}>
                <input type="radio" name="setting" value="auto_post" defaultChecked={b.automatic_mode_setting === "auto_post"} disabled={autopostLocked} />
                <div><strong>Post by itself {autopostLocked && <span className="badge">locked</span>}</strong><span className="muted">Each video posts once it passes its checks, and you get told. Only a video with a real problem stops and waits.</span></div>
              </label>
            </div>
            {b.autopost_revoked && <p className="small" style={{ marginTop: 10 }}>“Post by itself” has been switched off for your account by Rample.</p>}
            {!b.autopost_revoked && !meta.autopost_global_enabled && <p className="small" style={{ marginTop: 10 }}>“Post by itself” is switched off for everyone for now.</p>}
          </section>

          <section className="card">
            <div className="q"><span className="stepnum">2</span>How many videos a week?</div>
            <div className="pills">
              {[1, 2, 3].map((n) => <label key={n}><input type="radio" name="weekly_cap" value={n} defaultChecked={b.weekly_video_cap === n} /> {n} {n === 1 ? "video" : "videos"}</label>)}
            </div>
          </section>

          <section className="card stack">
            <div className="q" style={{ marginBottom: 0 }}><span className="stepnum">3</span>When should they post?</div>
            {slotRows.map((slot, i) => (
              <div key={i} className="row">
                <span style={{ minWidth: 80, fontWeight: 600 }}>Video {i + 1}</span>
                <select name={`slot_day_${i}`} defaultValue={slot.weekday} aria-label={`Video ${i + 1} day`}>
                  {SLOT_WEEKDAYS.map((d) => <option key={d} value={d}>{DAY_NAME[d]}</option>)}
                </select>
                <input type="time" name={`slot_time_${i}`} defaultValue={slot.time} aria-label={`Video ${i + 1} time`} />
              </div>
            ))}
            <p className="small muted" style={{ margin: 0 }}>One time per video. If you change how many videos a week, press Save once to get times for the new number, then adjust them. Each video is started a few hours early so it’s ready on time.</p>
            <div style={{ maxWidth: 340 }}>
              <label htmlFor="timezone">Your time zone</label>
              <select id="timezone" name="timezone" defaultValue={b.timezone}>
                {TIMEZONES.map(([tz, label]) => <option key={tz} value={tz}>{label}</option>)}
                {!TIMEZONES.some(([tz]) => tz === b.timezone) && <option value={b.timezone}>{b.timezone}</option>}
              </select>
            </div>
          </section>

          {needsConsent && (
            <section className="card stack">
              <h3 style={{ margin: 0 }}>Your OK (needed once)</h3>
              <ul className="small" style={{ margin: 0 }}>
                <li>Rample will make videos for you on a schedule with AI video tools, including videos you might later turn down.</li>
                <li>With “Post by itself”, Rample posts AI-made videos on your Instagram without asking first. You are told after each post.</li>
                <li>Every post carries Instagram’s AI-generated label.</li>
              </ul>
              <label className="row"><input type="checkbox" name="consent" /> I understand and agree.</label>
            </section>
          )}

          <details className="more">
            <summary>More options <span className="muted">Post as soon as ready, approve the plan first</span></summary>
            <div className="more-body stack">
              <label className="row" style={{ fontWeight: 400 }}><input type="checkbox" name="asap" defaultChecked={asap} /> Post each video as soon as it’s ready, instead of at set times (Rample makes one {cadenceText(b.weekly_video_cap)})</label>
              <label className="row" style={{ fontWeight: 400 }}><input type="checkbox" name="plan_approval" defaultChecked={b.plan_approval_required} /> Show me each plan first: stop before making the video (no video credits used) until I approve it</label>
            </div>
          </details>

          <div className="row spread" style={{ marginTop: 18 }}>
            <p className="small muted" style={{ margin: 0, maxWidth: 480 }}>{test ? "Changes apply to the next video, not to videos already being made." : "Changes apply from the next video. Turning it off stops videos being made from posting; “Ask me first” holds them for your OK."}</p>
            <Submit className="primary xl">Save</Submit>
          </div>
        </Form>

        <h2>Anything special coming up?</h2>
        <div className="card stack">
          <p className="small muted" style={{ margin: 0 }}>Point auto-posting videos (and suggested ideas) at a topic for a while. Prices and discounts still come only from your deals.</p>
          {steer ? (
            <div className="row">
              <span>Right now: <strong>{steer.direction}</strong> until {steer.end_date}</span>
              <Form action="endSteerAction"><Submit>Stop now</Submit></Form>
            </div>
          ) : (
            <Form action="steerAction" className="stack">
              <div><label htmlFor="direction">What should videos talk about?</label><input id="direction" name="direction" type="text" placeholder="our back-to-school week" maxLength={300} required /></div>
              <div className="two">
                <div><label htmlFor="start_date">Starting</label><input id="start_date" name="start_date" type="date" defaultValue={today} /></div>
                <div><label htmlFor="weeks">For how many weeks</label><input id="weeks" name="weeks" type="number" min={1} max={12} defaultValue={2} /></div>
              </div>
              <div><Submit>Save</Submit></div>
            </Form>
          )}
          <p className="small muted" style={{ margin: 0 }}>For dated events, holidays and days you’re closed, use <Link href="/calendar">Holidays &amp; events</Link>.</p>
        </div>

        <h2>Music</h2>
        <MusicSettingsCard businessId={businessId} back="/marketing#music" title="Music for auto-posted videos" intro="Every video Rample makes and posts for you uses this music. Rample can pick music that fits each video (and make a brand-new song for each one), always play your own song, or use no music. The same setting is used for videos you make yourself." />

        <h2 id="instagram">Instagram</h2>
        <div className="card stack">
          {conn ? (
            <div className="row">
              <span className={badgeClass(conn.status)}>{conn.status === "connected" ? "Connected" : "Needs reconnecting"}</span>
              <span>@{conn.username}</span>
              <a className="btn" href="/api/instagram/connect">Reconnect</a>
              <Form action="disconnectAction"><Submit className="danger" confirm="Disconnect Instagram? Auto-posting will pause and waiting posts will be held.">Disconnect</Submit></Form>
            </div>
          ) : (
            <div className="stack">
              <p className="small" style={{ margin: 0 }}>Posting works with Instagram professional accounts (Business or Creator). If your Instagram is linked to a Facebook Page, finish “Page Publishing Authorization” in Meta Business settings first so posts aren’t blocked.</p>
              <div><a className="btn primary lg" href="/api/instagram/connect">Connect Instagram</a>{config.socialMode === "mock" && <span className="small muted"> (demo mode: no real account is contacted)</span>}</div>
            </div>
          )}
          <p className="small muted" style={{ margin: 0 }}>Your Instagram login is stored encrypted. It’s never shown in the browser or given to the AI.</p>
        </div>

        <h2 id="alerts">Email alerts</h2>
        <Form action="saveAlertsAction" className="card stack">
          <p className="small muted" style={{ margin: 0 }}>Rample emails you when something needs you, at most one email of each kind a day.</p>
          <div style={{ maxWidth: 380 }}>
            <label htmlFor="notify_email">Send emails to</label>
            <input id="notify_email" name="notify_email" type="email" defaultValue={b.notify_email} placeholder="you@yourbusiness.com" />
          </div>
          {(Object.keys(EMAIL_GROUP_LABEL) as EmailGroup[]).map((g) => (
            <label key={g} className="row" style={{ fontWeight: 400 }}><input type="checkbox" name={`pref_${g}`} defaultChecked={prefs[g] !== false} /> {EMAIL_GROUP_LABEL[g]}</label>
          ))}
          <div><Submit>Save email alerts</Submit></div>
        </Form>

        {on && (
          <Form action="pauseAction" className="card row">
            <input type="hidden" name="paused" value={b.paused ? "false" : "true"} />
            <span style={{ flex: 1 }}>{b.paused ? "Auto-posting is paused. Nothing new is made and waiting posts are held." : "Need a break? Pausing holds everything without changing your settings."}</span>
            <Submit>{b.paused ? "Resume" : "Pause"}</Submit>
          </Form>
        )}

        {test && (
          <>
            <h2 id="test">Try it now</h2>
            <div className="card stack">
              <p className="small muted" style={{ margin: 0 }}>
                {b.automatic_mode_setting === "off"
                  ? "Choose “Ask me first” or “Post by itself” above and save, then try it."
                  : `Runs the whole thing right away with your current setting: idea, plan, video, then ${b.automatic_mode_setting === "auto_post" ? "posting" : "waiting for your OK under My videos"}. Try it as often as you like.`}
              </p>
              <div className="row">
                <Form action="runNowAction"><Submit className="primary">Make a test video now</Submit></Form>
                <Form action="advanceNowAction"><Submit>Hurry it along</Submit></Form>
              </div>
              <p className="small muted" style={{ margin: 0 }}>The video keeps being made in the background. “Hurry it along” checks on it right away instead of waiting a minute.</p>
            </div>
          </>
        )}

        <details className="more" style={{ marginTop: 28 }}>
          <summary>Past auto-posting videos <span className="muted">{runs.length}</span></summary>
          <div className="more-body">
            {runs.length === 0 ? <p className="muted" style={{ margin: 0 }}>None yet.</p> : (
              <table>
                <thead><tr><th>When</th><th>Setting</th><th>What happened</th><th></th></tr></thead>
                <tbody>
                  {runs.map((r) => (
                    <tr key={r.id}>
                      <td className="small">{fmtDate(r.created_at)}</td>
                      <td>{r.setting === "auto_post" ? "Post by itself" : r.setting === "review_first" ? "Ask me first" : r.setting.replace(/_/g, " ")}</td>
                      <td><span className={badgeClass(r.outcome ?? "pending")}>{r.outcome ? (STATUS_LABEL[r.outcome] ?? r.outcome.replace(/_/g, " ")) : "being made"}</span>{r.skip_reason && <div className="small muted">{r.skip_reason}</div>}</td>
                      <td>{r.project_id && <Link href={`/projects/${r.project_id}`}>Open</Link>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </details>
      </div>
    </Page>
  );
}
