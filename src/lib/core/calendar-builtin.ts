// Built-in US calendar of widely observed holidays and seasons (PRD v4 AM4-15).
// Conservative by decision of the product owner: no religious or political
// observances unless the owner adds them on the Calendar page. Dates are
// facts, so a person reviews this list every year (Q20). Last reviewed for 2026-2028.

export type DateRule =
  | { type: "fixed"; month: number; day: number }
  /** n = 1..4, or -1 for the last such weekday; weekday 0 = Monday ... 6 = Sunday. */
  | { type: "nth_weekday"; month: number; weekday: number; n: number }
  | { type: "after"; base: string; days: number }
  /** A season range; wraps into the next year when end is before start. */
  | { type: "range"; start: [number, number]; end: [number, number] };

export type BusinessTag = "all" | "food" | "beauty" | "retail" | "fitness" | "pets" | "flowers" | "health" | "services" | "kids";

export interface BuiltinItem {
  id: string;
  name: string;
  kind: "holiday" | "season";
  rule: DateRule;
  /** Days before the start date the item becomes usable. */
  leadDays: number;
  tags: BusinessTag[];
  /** 0..1, how strongly it suits the tagged businesses. */
  weight: number;
}

export const BUILTIN_CALENDAR: BuiltinItem[] = [
  { id: "new-year", name: "New Year", kind: "holiday", rule: { type: "fixed", month: 1, day: 1 }, leadDays: 10, tags: ["all"], weight: 0.7 },
  { id: "new-year-fitness", name: "New Year's resolutions", kind: "season", rule: { type: "range", start: [1, 1], end: [1, 31] }, leadDays: 7, tags: ["fitness", "health", "beauty"], weight: 0.9 },
  { id: "valentines", name: "Valentine's Day", kind: "holiday", rule: { type: "fixed", month: 2, day: 14 }, leadDays: 14, tags: ["food", "beauty", "flowers", "retail"], weight: 1 },
  { id: "spring", name: "Spring", kind: "season", rule: { type: "range", start: [3, 20], end: [6, 20] }, leadDays: 7, tags: ["all"], weight: 0.4 },
  { id: "mothers-day", name: "Mother's Day", kind: "holiday", rule: { type: "nth_weekday", month: 5, weekday: 6, n: 2 }, leadDays: 14, tags: ["food", "beauty", "flowers", "retail"], weight: 1 },
  { id: "graduation", name: "Graduation season", kind: "season", rule: { type: "range", start: [5, 1], end: [6, 15] }, leadDays: 7, tags: ["beauty", "food", "flowers", "retail"], weight: 0.6 },
  { id: "memorial-day", name: "Memorial Day weekend", kind: "holiday", rule: { type: "nth_weekday", month: 5, weekday: 0, n: -1 }, leadDays: 7, tags: ["food", "retail"], weight: 0.5 },
  { id: "fathers-day", name: "Father's Day", kind: "holiday", rule: { type: "nth_weekday", month: 6, weekday: 6, n: 3 }, leadDays: 14, tags: ["food", "beauty", "retail"], weight: 0.9 },
  { id: "summer", name: "Summer", kind: "season", rule: { type: "range", start: [6, 21], end: [9, 22] }, leadDays: 7, tags: ["all"], weight: 0.4 },
  { id: "independence-day", name: "Fourth of July", kind: "holiday", rule: { type: "fixed", month: 7, day: 4 }, leadDays: 10, tags: ["food", "retail"], weight: 0.6 },
  { id: "back-to-school", name: "Back to school", kind: "season", rule: { type: "range", start: [8, 1], end: [9, 10] }, leadDays: 10, tags: ["beauty", "retail", "kids", "food"], weight: 0.8 },
  { id: "labor-day", name: "Labor Day weekend", kind: "holiday", rule: { type: "nth_weekday", month: 9, weekday: 0, n: 1 }, leadDays: 7, tags: ["food", "retail"], weight: 0.5 },
  { id: "fall", name: "Fall", kind: "season", rule: { type: "range", start: [9, 23], end: [12, 20] }, leadDays: 7, tags: ["all"], weight: 0.4 },
  { id: "halloween", name: "Halloween", kind: "holiday", rule: { type: "fixed", month: 10, day: 31 }, leadDays: 14, tags: ["food", "retail", "beauty", "kids", "pets"], weight: 0.8 },
  { id: "thanksgiving", name: "Thanksgiving", kind: "holiday", rule: { type: "nth_weekday", month: 11, weekday: 3, n: 4 }, leadDays: 14, tags: ["food", "flowers", "all"], weight: 0.8 },
  { id: "black-friday", name: "Black Friday", kind: "holiday", rule: { type: "after", base: "thanksgiving", days: 1 }, leadDays: 10, tags: ["retail", "beauty", "fitness"], weight: 0.8 },
  { id: "small-business-saturday", name: "Small Business Saturday", kind: "holiday", rule: { type: "after", base: "thanksgiving", days: 2 }, leadDays: 10, tags: ["all"], weight: 1 },
  { id: "holiday-season", name: "The holiday season", kind: "season", rule: { type: "range", start: [12, 1], end: [12, 31] }, leadDays: 10, tags: ["all"], weight: 0.7 },
  { id: "new-years-eve", name: "New Year's Eve", kind: "holiday", rule: { type: "fixed", month: 12, day: 31 }, leadDays: 10, tags: ["food", "beauty", "retail"], weight: 0.8 },
  { id: "winter", name: "Winter", kind: "season", rule: { type: "range", start: [12, 21], end: [3, 19] }, leadDays: 7, tags: ["all"], weight: 0.3 },
];

const pad = (n: number) => String(n).padStart(2, "0");
const iso = (y: number, m: number, d: number) => {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
};

export function addDays(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  return iso(y, m, d + days);
}

export function nthWeekday(year: number, month: number, weekday: number, n: number): string {
  if (n === -1) {
    const last = new Date(Date.UTC(year, month, 0)); // last day of month
    const wd = (last.getUTCDay() + 6) % 7;
    return iso(year, month, last.getUTCDate() - ((wd - weekday + 7) % 7));
  }
  const first = new Date(Date.UTC(year, month - 1, 1));
  const wd = (first.getUTCDay() + 6) % 7;
  return iso(year, month, 1 + ((weekday - wd + 7) % 7) + (n - 1) * 7);
}

/** The dates of one occurrence of a built-in item, for the year its start falls in. */
export function resolveBuiltin(item: BuiltinItem, year: number): { start: string; end: string } {
  const r = item.rule;
  if (r.type === "fixed") {
    const d = iso(year, r.month, r.day);
    return { start: d, end: d };
  }
  if (r.type === "nth_weekday") {
    const d = nthWeekday(year, r.month, r.weekday, r.n);
    return { start: d, end: d };
  }
  if (r.type === "after") {
    const base = BUILTIN_CALENDAR.find((b) => b.id === r.base)!;
    const d = addDays(resolveBuiltin(base, year).start, r.days);
    return { start: d, end: d };
  }
  const start = iso(year, r.start[0], r.start[1]);
  const wraps = r.end[0] < r.start[0] || (r.end[0] === r.start[0] && r.end[1] < r.start[1]);
  return { start, end: iso(wraps ? year + 1 : year, r.end[0], r.end[1]) };
}

const TAG_WORDS: [RegExp, BusinessTag][] = [
  [/bak|cafe|coffee|restaurant|pizza|food|deli|bar\b|brew|taco|donut|dessert|ice cream|catering|kitchen/i, "food"],
  [/barber|salon|hair|nail|spa|beauty|lash|brow|makeup|esthetic|wax|tattoo/i, "beauty"],
  [/shop|store|boutique|retail|gift|clothing|apparel|jewel|book|record|thrift/i, "retail"],
  [/gym|fitness|yoga|pilates|crossfit|martial|dance|boxing|cycle|climb/i, "fitness"],
  [/pet|dog|cat|groom|vet/i, "pets"],
  [/flor|flower|plant|garden|nursery/i, "flowers"],
  [/dent|clinic|chiro|physio|therap|health|medical|optom|massage/i, "health"],
  [/kid|child|tutor|daycare|toy|school/i, "kids"],
];

export function businessTags(businessType: string): BusinessTag[] {
  const tags = new Set<BusinessTag>(["all"]);
  for (const [re, tag] of TAG_WORDS) if (re.test(businessType)) tags.add(tag);
  if (tags.size === 1) tags.add("services");
  return [...tags];
}

/** Items tagged for this business type ("all" suits everyone). */
export function builtinFor(businessType: string): BuiltinItem[] {
  const tags = businessTags(businessType);
  return BUILTIN_CALENDAR.filter((i) => i.tags.some((t) => t === "all" || tags.includes(t)));
}
