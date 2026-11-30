// Posting schedule, time zones and cadence (PRD v4 AM4-4, AM4-5, AM4-7).
// Every local time is resolved through the IANA time zone name, never a fixed
// UTC offset, so daylight saving time changes are handled by Intl.

export const SLOT_WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type SlotWeekday = (typeof SLOT_WEEKDAYS)[number];

export interface PostSlot {
  weekday: SlotWeekday;
  /** Local time, 24-hour "HH:MM". */
  time: string;
}

export const DEFAULT_TIMEZONE = "America/Chicago";
/** Start a run this long before its slot until there are 10 completed runs to measure (AM4-7). */
export const DEFAULT_LEAD_HOURS = 6;
/** A late video still posts if it is ready within this window after its slot. */
export const GRACE_HOURS = 6;

/** Default slots by weekly cap: 1 = Tue 11:00; 2 = Tue and Fri; 3 = Mon, Wed and Fri. */
export function defaultSlots(cap: number): PostSlot[] {
  if (cap >= 3) return [{ weekday: "mon", time: "11:00" }, { weekday: "wed", time: "11:00" }, { weekday: "fri", time: "11:00" }];
  if (cap === 2) return [{ weekday: "tue", time: "11:00" }, { weekday: "fri", time: "11:00" }];
  return [{ weekday: "tue", time: "11:00" }];
}

export function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return Boolean(tz);
  } catch {
    return false;
  }
}

export function parseSlots(raw: unknown): PostSlot[] {
  if (!Array.isArray(raw)) return [];
  const out: PostSlot[] = [];
  for (const s of raw) {
    if (!s || typeof s !== "object") continue;
    const w = String((s as Record<string, unknown>).weekday ?? "").toLowerCase().slice(0, 3) as SlotWeekday;
    const t = String((s as Record<string, unknown>).time ?? "");
    if (SLOT_WEEKDAYS.includes(w) && /^([01]\d|2[0-3]):[0-5]\d$/.test(t)) out.push({ weekday: w, time: t });
  }
  return out;
}

/** Stored as post_slots = "asap": no slots; each video posts when ready, runs spaced 168 / cap hours apart (AM4-4). */
export const ASAP = "asap";

/** The number of slots equals the weekly cap; stored slots that do not fit fall back to the defaults. */
export function effectiveSlots(stored: unknown, cap: number): PostSlot[] {
  if (stored === ASAP) return [];
  const slots = parseSlots(stored);
  return slots.length === cap ? slots : defaultSlots(cap);
}

/** Without slots, runs are spaced 168 / cap hours apart (7, 3.5 and 2.33 days). */
export function intervalHours(cap: number): number {
  return 168 / Math.min(3, Math.max(1, cap));
}

export interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  /** 0 = Monday ... 6 = Sunday */
  weekday: number;
}

const WD: Record<string, number> = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };

export function zonedParts(date: Date, tz: string): ZonedParts {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    weekday: "short",
    hourCycle: "h23",
  }).formatToParts(date);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return {
    year: Number(get("year")),
    month: Number(get("month")),
    day: Number(get("day")),
    hour: Number(get("hour")) % 24,
    minute: Number(get("minute")),
    weekday: WD[get("weekday")] ?? 0,
  };
}

/** The UTC instant of a local wall-clock time in a time zone (DST-aware). */
export function zonedToUtc(year: number, month: number, day: number, hour: number, minute: number, tz: string): Date {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  let t = guess;
  // Two passes converge for every real offset, including the day DST changes.
  for (let i = 0; i < 3; i++) {
    const p = zonedParts(new Date(t), tz);
    const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
    const diff = asUtc - guess;
    if (diff === 0) break;
    t -= diff;
  }
  return new Date(t);
}

/** Local calendar date (YYYY-MM-DD) of an instant in a time zone. */
export function localDate(date: Date, tz: string): string {
  const p = zonedParts(date, tz);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

/** The first slot instant strictly after `after`. */
export function nextSlotAfter(after: Date, slots: PostSlot[], tz: string): Date | null {
  if (!slots.length) return null;
  const start = zonedParts(after, tz);
  let best: Date | null = null;
  for (let offset = 0; offset <= 8; offset++) {
    // Walk local calendar days; Date.UTC handles month and year rollover.
    const d = new Date(Date.UTC(start.year, start.month - 1, start.day + offset, 12));
    const wd = (d.getUTCDay() + 6) % 7;
    for (const s of slots) {
      if (SLOT_WEEKDAYS.indexOf(s.weekday) !== wd) continue;
      const [h, m] = s.time.split(":").map(Number);
      const at = zonedToUtc(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), h, m, tz);
      if (at.getTime() > after.getTime() && (!best || at < best)) best = at;
    }
    if (best) return best;
  }
  return best;
}

export interface ScheduleInput {
  slots: PostSlot[];
  timezone: string;
  cap: number;
  leadHours: number;
}

/**
 * When the scheduler should start the run for the next slot after `from`
 * (slot minus lead). With no slots: from + interval(cap). Returns the start
 * time and the slot it targets (null = post when ready).
 */
export function nextRunPlan(from: Date, s: ScheduleInput): { runAt: Date; targetPostAt: Date | null } {
  if (!s.slots.length) return { runAt: new Date(from.getTime() + intervalHours(s.cap) * 3_600_000), targetPostAt: null };
  const leadMs = s.leadHours * 3_600_000;
  // The earliest slot whose start time (slot - lead) is not in the past.
  let slot = nextSlotAfter(new Date(from.getTime() + leadMs - 1), s.slots, s.timezone);
  if (!slot) return { runAt: new Date(from.getTime() + intervalHours(s.cap) * 3_600_000), targetPostAt: null };
  if (slot.getTime() - leadMs < from.getTime()) slot = nextSlotAfter(slot, s.slots, s.timezone) ?? slot;
  return { runAt: new Date(slot.getTime() - leadMs), targetPostAt: slot };
}

/** The slot a run started at `startedAt` is aiming for: the first slot at least `minLeadHours` away, else the next one. */
export function targetSlotFor(startedAt: Date, s: ScheduleInput): Date | null {
  if (!s.slots.length) return null;
  return nextSlotAfter(startedAt, s.slots, s.timezone);
}

/** The 90th percentile of completed run durations once there are 10 of them, else the default lead. */
export function leadHoursFrom(durationsHours: number[]): number {
  const d = durationsHours.filter((x) => Number.isFinite(x) && x > 0).sort((a, b) => a - b);
  if (d.length < 10) return DEFAULT_LEAD_HOURS;
  const idx = Math.min(d.length - 1, Math.ceil(0.9 * d.length) - 1);
  // Never plan less than an hour or more than two days ahead.
  return Math.min(48, Math.max(1, Math.round(d[idx] * 100) / 100));
}

export type PostTiming = { action: "post_now" } | { action: "wait"; until: Date } | { action: "late"; nextSlot: Date | null; reason: string };

/**
 * When a ready video should post (AM4-7): at its slot; if it is late, post
 * now inside the 6-hour grace window, else hold it for the next slot.
 */
export function postTiming(now: Date, targetPostAt: Date | null, s: Pick<ScheduleInput, "slots" | "timezone">): PostTiming {
  if (!targetPostAt) return { action: "post_now" };
  if (now.getTime() < targetPostAt.getTime()) return { action: "wait", until: targetPostAt };
  if (now.getTime() - targetPostAt.getTime() <= GRACE_HOURS * 3_600_000) return { action: "post_now" };
  return { action: "late", nextSlot: nextSlotAfter(now, s.slots, s.timezone), reason: `The video was ready more than ${GRACE_HOURS} hours after its posting time, so it moves to the next slot` };
}

const WEEKDAY_LABEL: Record<SlotWeekday, string> = { mon: "Mon", tue: "Tue", wed: "Wed", thu: "Thu", fri: "Fri", sat: "Sat", sun: "Sun" };

export function slotLabel(s: PostSlot): string {
  const [h, m] = s.time.split(":").map(Number);
  const ampm = h >= 12 ? "pm" : "am";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${WEEKDAY_LABEL[s.weekday]} ${h12}${m ? `:${String(m).padStart(2, "0")}` : ""}${ampm}`;
}

/** "Tue, Dec 2, 11:00 AM CST" in the owner's time zone. */
export function fmtInZone(d: Date | string | null | undefined, tz: string): string {
  if (!d) return "";
  return new Date(d).toLocaleString("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" });
}
