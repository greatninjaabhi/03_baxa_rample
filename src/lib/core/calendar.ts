// Ideation calendar windows and facts (PRD v4 AM4-15). Dates resolve in the
// business's time zone against the planned post date, not the day the run starts.
import { addDays, builtinFor, resolveBuiltin } from "./calendar-builtin";

export interface OwnerCalendarItem {
  id: string;
  title: string;
  kind: "event" | "holiday" | "closure" | "note";
  start_date: string;
  end_date: string;
  repeat_yearly: boolean;
  use_in_videos: boolean;
  lead_days: number;
  notes: string;
}

export interface CalendarCandidate {
  /** Cited by Claude as calendar:<id>. Built-ins are "b-<id>", owner items keep their row id. */
  id: string;
  source: "builtin" | "owner";
  kind: "holiday" | "season" | "event" | "closure" | "note" | "owner_holiday";
  name: string;
  notes: string;
  start: string;
  end: string;
  leadDays: number;
  weight: number;
  /** Days from the planned post date to the start (negative once it has started). */
  daysUntil: number;
}

const days = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/** An item is active from start - lead to its end date. */
export function inWindow(c: { start: string; end: string; leadDays: number }, postDate: string): boolean {
  return addDays(c.start, -c.leadDays) <= postDate && postDate <= c.end;
}

function occurrences(start: string, end: string, repeat: boolean, postDate: string): { start: string; end: string }[] {
  if (!repeat) return [{ start, end }];
  const y = Number(postDate.slice(0, 4));
  const span = days(start, end);
  return [y - 1, y, y + 1].map((yr) => {
    const s = `${yr}${start.slice(4)}`;
    return { start: s, end: addDays(s, span) };
  });
}

/**
 * Every calendar item usable for a post on `postDate`: built-ins for this
 * business type (minus muted ones) and the owner's items marked "use in
 * videos". An expired item is never offered.
 */
export function activeCalendarItems(input: { businessType: string; mutedBuiltinIds: string[]; ownerItems: OwnerCalendarItem[]; postDate: string }): CalendarCandidate[] {
  const out: CalendarCandidate[] = [];
  const y = Number(input.postDate.slice(0, 4));
  for (const b of builtinFor(input.businessType)) {
    if (input.mutedBuiltinIds.includes(b.id)) continue;
    for (const yr of [y - 1, y, y + 1]) {
      const r = resolveBuiltin(b, yr);
      const c = { start: r.start, end: r.end, leadDays: b.leadDays };
      if (!inWindow(c, input.postDate)) continue;
      out.push({ id: `b-${b.id}`, source: "builtin", kind: b.kind, name: b.name, notes: "", start: r.start, end: r.end, leadDays: b.leadDays, weight: b.weight, daysUntil: days(input.postDate, r.start) });
      break;
    }
  }
  for (const o of input.ownerItems) {
    if (!o.use_in_videos) continue;
    for (const occ of occurrences(o.start_date, o.end_date, o.repeat_yearly, input.postDate)) {
      const c = { start: occ.start, end: occ.end, leadDays: o.lead_days };
      if (!inWindow(c, input.postDate)) continue;
      out.push({
        id: o.id,
        source: "owner",
        kind: o.kind === "holiday" ? "owner_holiday" : o.kind,
        name: o.title,
        notes: o.notes,
        start: occ.start,
        end: occ.end,
        leadDays: o.lead_days,
        weight: 1,
        daysUntil: days(input.postDate, occ.start),
      });
      break;
    }
  }
  return out.sort((a, b) => a.daysUntil - b.daysUntil);
}

/** Text the fact validator accepts from calendar items: names, owner notes, and their dates. */
export function calendarFactTexts(items: CalendarCandidate[]): { text: string; dates: string[] }[] {
  return items.map((c) => {
    const span = Math.min(14, Math.max(0, days(c.start, c.end)));
    const dates = [...new Set([...Array.from({ length: span + 1 }, (_, i) => addDays(c.start, i)), c.end])];
    return { text: c.source === "owner" ? `${c.name}. ${c.notes}` : c.name, dates };
  });
}

/** A closure covering, or starting within 2 days after, the post date. */
export function closureNear(items: CalendarCandidate[], postDate: string): CalendarCandidate | null {
  return items.find((c) => c.kind === "closure" && addDays(c.start, -2) <= postDate && postDate <= c.end) ?? null;
}

export function describeWindow(c: CalendarCandidate): string {
  if (c.daysUntil > 0) return `${c.name} starts in ${c.daysUntil} day${c.daysUntil === 1 ? "" : "s"}`;
  if (c.daysUntil === 0) return `${c.name} is on the posting day`;
  return `${c.name} is under way`;
}
