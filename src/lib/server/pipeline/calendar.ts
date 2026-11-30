// Owner calendar (PRD v4 AM4-15): local events, closures, the owner's own
// holidays and notes, plus the built-in items with a Mute switch.
import { addDays, BUILTIN_CALENDAR, builtinFor, resolveBuiltin } from "../../core/calendar-builtin";
import { activeCalendarItems, type OwnerCalendarItem } from "../../core/calendar";
import { localDate } from "../../core/schedule";
import { audit } from "../audit";
import { maybe, newId, q, UserError } from "../db";
import { getBusiness, getOwnerCalendar, mutedBuiltins } from "../repo";

export interface CalendarInput {
  title: string;
  kind: "event" | "holiday" | "closure" | "note";
  start_date: string;
  end_date: string;
  repeat_yearly: boolean;
  use_in_videos: boolean;
  lead_days: number;
  notes: string;
}

function check(i: CalendarInput): CalendarInput {
  const title = i.title.trim().slice(0, 120);
  if (!title) throw new UserError("Give the item a title.");
  if (!["event", "holiday", "closure", "note"].includes(i.kind)) throw new UserError("Choose a kind.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(i.start_date) || !/^\d{4}-\d{2}-\d{2}$/.test(i.end_date)) throw new UserError("Pick a start and end date.");
  if (i.end_date < i.start_date) throw new UserError("The end date must be on or after the start date.");
  const lead = Number.isInteger(i.lead_days) ? Math.min(60, Math.max(0, i.lead_days)) : 7;
  return { ...i, title, lead_days: lead, notes: i.notes.trim().slice(0, 500) };
}

export async function addItem(businessId: string, actor: string, input: CalendarInput): Promise<string> {
  const i = check(input);
  const id = newId("cal_");
  await q(
    "INSERT INTO calendar_items (id, business_id, title, kind, start_date, end_date, repeat_yearly, use_in_videos, lead_days, notes) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
    [id, businessId, i.title, i.kind, i.start_date, i.end_date, i.repeat_yearly, i.use_in_videos, i.lead_days, i.notes],
  );
  await audit(actor, "calendar.added", "calendar_item", id, { kind: i.kind });
  return id;
}

export async function updateItem(businessId: string, actor: string, id: string, input: CalendarInput): Promise<void> {
  const i = check(input);
  const r = await q(
    "UPDATE calendar_items SET title=$3, kind=$4, start_date=$5, end_date=$6, repeat_yearly=$7, use_in_videos=$8, lead_days=$9, notes=$10 WHERE id = $1 AND business_id = $2 RETURNING id",
    [id, businessId, i.title, i.kind, i.start_date, i.end_date, i.repeat_yearly, i.use_in_videos, i.lead_days, i.notes],
  );
  if (!r.length) throw new UserError("Calendar item not found.");
  await audit(actor, "calendar.updated", "calendar_item", id);
}

export async function deleteItem(businessId: string, actor: string, id: string): Promise<void> {
  await q("DELETE FROM calendar_items WHERE id = $1 AND business_id = $2", [id, businessId]);
  await audit(actor, "calendar.deleted", "calendar_item", id);
}

export async function setMuted(businessId: string, actor: string, builtinId: string, muted: boolean): Promise<void> {
  if (!BUILTIN_CALENDAR.some((b) => b.id === builtinId)) throw new UserError("Unknown calendar item.");
  if (muted) await q("INSERT INTO calendar_mutes (business_id, builtin_id) VALUES ($1,$2) ON CONFLICT DO NOTHING", [businessId, builtinId]);
  else await q("DELETE FROM calendar_mutes WHERE business_id = $1 AND builtin_id = $2", [businessId, builtinId]);
  await audit(actor, muted ? "calendar.muted" : "calendar.unmuted", "business", businessId, { builtinId });
}

export interface CalendarRow {
  key: string;
  source: "builtin" | "owner";
  id: string;
  title: string;
  kind: string;
  start: string;
  end: string;
  muted: boolean;
  owner: OwnerCalendarItem | null;
  /** How many videos used this item. */
  used: number;
}

/** The next 90 days: owner items and built-in items in one list. */
export async function calendarList(businessId: string, now = new Date()): Promise<CalendarRow[]> {
  const b = await getBusiness(businessId);
  const today = localDate(now, b.timezone || "America/Chicago");
  const horizon = addDays(today, 90);
  const muted = new Set(await mutedBuiltins(businessId));
  const usage = new Map(
    (await q<{ calendar_ref: string; n: number }>("SELECT calendar_ref, COUNT(*)::int AS n FROM concepts WHERE business_id = $1 AND calendar_ref IS NOT NULL AND (selected OR picked) GROUP BY calendar_ref", [businessId])).map((r) => [r.calendar_ref, Number(r.n)]),
  );
  const rows: CalendarRow[] = [];
  const y = Number(today.slice(0, 4));
  for (const item of builtinFor(b.business_type)) {
    for (const yr of [y - 1, y, y + 1]) {
      const r = resolveBuiltin(item, yr);
      if (r.end < today || r.start > horizon) continue;
      rows.push({ key: `b-${item.id}-${yr}`, source: "builtin", id: item.id, title: item.name, kind: item.kind, start: r.start, end: r.end, muted: muted.has(item.id), owner: null, used: usage.get(`b-${item.id}`) ?? 0 });
    }
  }
  for (const o of await getOwnerCalendar(businessId)) {
    const span = Math.round((Date.parse(o.end_date) - Date.parse(o.start_date)) / 86_400_000);
    const starts = o.repeat_yearly ? [y - 1, y, y + 1].map((yr) => `${yr}${o.start_date.slice(4)}`) : [o.start_date];
    for (const st of starts) {
      const en = addDays(st, span);
      if (en < today || st > horizon) continue;
      rows.push({ key: `${o.id}-${st}`, source: "owner", id: o.id, title: o.title, kind: o.kind, start: st, end: en, muted: false, owner: o, used: usage.get(o.id) ?? 0 });
    }
  }
  return rows.sort((a, b) => a.start.localeCompare(b.start) || a.title.localeCompare(b.title));
}

/** Which items the next ideas could use in the next 30 days (checked weekly). */
export async function upcomingForIdeas(businessId: string, now = new Date()) {
  const b = await getBusiness(businessId);
  const today = localDate(now, b.timezone || "America/Chicago");
  const seen = new Map<string, { id: string; name: string; from: string }>();
  for (let d = 0; d <= 30; d += 3) {
    const date = addDays(today, d);
    for (const c of activeCalendarItems({ businessType: b.business_type, mutedBuiltinIds: await mutedBuiltins(businessId), ownerItems: await getOwnerCalendar(businessId), postDate: date })) {
      if (c.kind === "closure" || c.kind === "note") continue;
      if (!seen.has(c.id)) seen.set(c.id, { id: c.id, name: c.name, from: date });
    }
  }
  return [...seen.values()];
}

export async function getItem(businessId: string, id: string) {
  return maybe<OwnerCalendarItem>("SELECT * FROM calendar_items WHERE id = $1 AND business_id = $2", [id, businessId]);
}
