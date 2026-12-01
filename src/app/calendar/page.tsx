import { addCalendarItemAction, deleteCalendarItemAction, muteBuiltinAction, updateCalendarItemAction } from "../actions";
import { Flash } from "@/components/Flash";
import { Submit } from "@/components/Submit";
import { requireUser } from "@/lib/server/auth";
import { calendarList, upcomingForIdeas } from "@/lib/server/pipeline/calendar";
import { getBusiness } from "@/lib/server/repo";
import { localDate } from "@/lib/core/schedule";
import { Page } from "@/components/Page";

const KIND_LABEL: Record<string, string> = { event: "Event", holiday: "Holiday", closure: "Closed", note: "Note", season: "Season" };

function fmt(d: string): string {
  return new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

export default async function CalendarPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const { businessId } = await requireUser();
  const sp = await searchParams;
  const [b, rows, upcoming] = await Promise.all([getBusiness(businessId), calendarList(businessId), upcomingForIdeas(businessId)]);
  const today = localDate(new Date(), b.timezone || "America/Chicago");
  const editing = sp.edit ? rows.find((r) => r.source === "owner" && r.id === sp.edit)?.owner ?? null : null;
  return (
    <Page section="marketing" active="calendar" crumbs={["Marketing"]} title="Calendar">
      <p className="muted">Ideas use your calendar to stay timely: built-in US holidays and seasons, promotions that start or end soon, and your own events. Anything you type into an item can be stated in a video. A closure changes what the videos say; it never skips a post.</p>
      <Flash searchParams={sp} />

      <div className="card stack">
        <h3>Ideas in the next 30 days could use</h3>
        {upcoming.length ? (
          <div className="row">{upcoming.map((u) => <span key={u.id} className="badge accent">{u.name}</span>)}</div>
        ) : (
          <p className="small muted">Nothing on the calendar is in its window in the next 30 days. Add an event below.</p>
        )}
      </div>

      <form action={editing ? updateCalendarItemAction : addCalendarItemAction} className="card stack" id="add">
        <h3>{editing ? `Edit "${editing.title}"` : "Add to your calendar"}</h3>
        {editing && <input type="hidden" name="id" value={editing.id} />}
        <div className="two">
          <div><label htmlFor="title">Title</label><input id="title" name="title" type="text" required maxLength={120} defaultValue={editing?.title} placeholder="Sidewalk sale, closed for inventory, our 5th birthday" /></div>
          <div>
            <label htmlFor="kind">Kind</label>
            <select id="kind" name="kind" defaultValue={editing?.kind ?? "event"}>
              <option value="event">Event (a video can be about it)</option>
              <option value="holiday">Holiday you celebrate</option>
              <option value="closure">Closure (videos will not invite visits then)</option>
              <option value="note">Note (context only)</option>
            </select>
          </div>
          <div><label htmlFor="start_date">Start</label><input id="start_date" name="start_date" type="date" required defaultValue={editing?.start_date ?? today} /></div>
          <div><label htmlFor="end_date">End</label><input id="end_date" name="end_date" type="date" defaultValue={editing?.end_date} /></div>
          <div><label htmlFor="lead_days">Start mentioning it this many days before</label><input id="lead_days" name="lead_days" type="number" min={0} max={60} defaultValue={editing?.lead_days ?? 7} /></div>
          <div><label htmlFor="notes">Notes (may be stated in videos)</label><input id="notes" name="notes" type="text" maxLength={500} defaultValue={editing?.notes} placeholder="Live music from 5pm" /></div>
        </div>
        <label className="row" style={{ fontWeight: 400 }}><input type="checkbox" name="repeat_yearly" defaultChecked={editing?.repeat_yearly} /> Repeats every year</label>
        <label className="row" style={{ fontWeight: 400 }}><input type="checkbox" name="use_in_videos" defaultChecked={editing ? editing.use_in_videos : true} /> Use in videos</label>
        <div className="row">
          <Submit className="primary">{editing ? "Save" : "Add"}</Submit>
          {editing && <a href="/calendar" className="btn">Cancel</a>}
        </div>
      </form>

      <h2>Next 90 days</h2>
      <div className="card">
        {rows.length === 0 ? <p className="muted">Nothing in the next 90 days.</p> : (
          <table>
            <thead><tr><th>Dates</th><th>Item</th><th>Kind</th><th>Videos</th><th></th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key} style={r.muted ? { opacity: 0.55 } : undefined}>
                  <td className="small">{fmt(r.start)}{r.end !== r.start ? ` to ${fmt(r.end)}` : ""}</td>
                  <td>
                    {r.title}
                    {r.source === "builtin" && <span className="muted small"> · built in</span>}
                    {r.owner?.notes && <div className="small muted">{r.owner.notes}</div>}
                    {r.owner && !r.owner.use_in_videos && <div className="small muted">not used in videos</div>}
                  </td>
                  <td><span className={r.kind === "closure" ? "badge warn" : "badge"}>{KIND_LABEL[r.kind] ?? r.kind}</span></td>
                  <td className="small">{r.used}</td>
                  <td>
                    {r.source === "builtin" ? (
                      <form action={muteBuiltinAction}>
                        <input type="hidden" name="builtin_id" value={r.id} />
                        <input type="hidden" name="muted" value={r.muted ? "false" : "true"} />
                        <Submit>{r.muted ? "Unmute" : "Mute"}</Submit>
                      </form>
                    ) : (
                      <div className="row">
                        <a className="btn" href={`/calendar?edit=${r.id}#add`}>Edit</a>
                        <form action={deleteCalendarItemAction}>
                          <input type="hidden" name="id" value={r.id} />
                          <Submit className="danger" confirm={`Delete "${r.title}"?`}>Delete</Submit>
                        </form>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <p className="small muted">Built-in dates are a short list of widely observed US holidays and seasons, reviewed every year. Religious and political observances are not included; add the ones you celebrate yourself.</p>
    </Page>
  );
}
