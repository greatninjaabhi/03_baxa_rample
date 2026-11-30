// Deterministic fact validator (PRD Sections 6.1, 6.2, 7.6; FR-31.11).
// Extracts every price, percentage, weekday, time, and date from generated
// text and checks each one against the facts the owner supplied.

import { WEEKDAYS, type Weekday } from "./vocab";

export type FactKind = "price" | "percent" | "weekday" | "time" | "date";

export interface Fact {
  kind: FactKind;
  /** Normalized value: cents for prices, number for percent, canonical weekday, minutes after midnight, MM-DD for dates. */
  value: string;
  raw: string;
}

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6,
  jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11,
  november: 11, dec: 12, december: 12,
};

const pad = (n: number) => String(n).padStart(2, "0");

function validMonthDay(m: number, d: number): boolean {
  return m >= 1 && m <= 12 && d >= 1 && d <= 31;
}

export function priceToCents(raw: string): string | null {
  const m = raw.replace(/[,\s$]/g, "").match(/^(\d+)(?:\.(\d{1,2}))?$/);
  if (!m) return null;
  const cents = Number(m[1]) * 100 + (m[2] ? Number(m[2].padEnd(2, "0")) : 0);
  return String(cents);
}

export function extractFacts(text: string): Fact[] {
  const facts: Fact[] = [];
  if (!text) return facts;
  const add = (kind: FactKind, value: string, raw: string) => facts.push({ kind, value, raw: raw.trim() });

  // Prices: "$25", "$ 25.00", "$1,200", "25 dollars", "25 bucks".
  for (const m of text.matchAll(/\$\s?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?/g)) {
    const cents = priceToCents(`${m[1]}${m[2] ? "." + m[2] : ""}`);
    if (cents) add("price", cents, m[0]);
  }
  for (const m of text.matchAll(/\b(\d+(?:\.\d{1,2})?)\s?(?:dollars?|bucks|usd)\b/gi)) {
    const cents = priceToCents(m[1]);
    if (cents) add("price", cents, m[0]);
  }

  // Percentages: "20%", "20 percent", and "half price / half off" as 50%.
  for (const m of text.matchAll(/(\d+(?:\.\d+)?)\s?(?:%|percent\b)/gi)) add("percent", String(Number(m[1])), m[0]);
  for (const m of text.matchAll(/\bhalf[\s-]?(?:price|off|priced)\b/gi)) add("percent", "50", m[0]);

  // Weekdays: "Tuesday", "Tuesdays", "tues" is not accepted to avoid false hits.
  for (const m of text.matchAll(/\b(mon|tues|wednes|thurs|fri|satur|sun)days?\b/gi)) {
    const day = WEEKDAYS.find((d) => d.startsWith(m[1].toLowerCase()));
    if (day) add("weekday", day, m[0]);
  }

  // Times: "3pm", "3:30 p.m.", "noon", "midnight", "15:00".
  const timeSpans: [number, number][] = [];
  for (const m of text.matchAll(/\b(\d{1,2})(?::(\d{2}))?\s?([ap])\.?\s?m\b\.?/gi)) {
    let h = Number(m[1]);
    const min = m[2] ? Number(m[2]) : 0;
    if (h < 1 || h > 12 || min > 59) continue;
    const pm = m[3].toLowerCase() === "p";
    if (h === 12) h = pm ? 12 : 0;
    else if (pm) h += 12;
    add("time", String(h * 60 + min), m[0]);
    timeSpans.push([m.index!, m.index! + m[0].length]);
  }
  for (const m of text.matchAll(/\b([01]?\d|2[0-3]):([0-5]\d)\b/g)) {
    if (timeSpans.some(([s, e]) => m.index! >= s && m.index! < e)) continue;
    add("time", String(Number(m[1]) * 60 + Number(m[2])), m[0]);
  }
  for (const m of text.matchAll(/\b(noon|midday)\b/gi)) add("time", "720", m[0]);
  for (const m of text.matchAll(/\bmidnight\b/gi)) add("time", "0", m[0]);

  // Dates: "Nov 20", "November 20th", "11/20", "11/20/2026", "2026-11-20".
  for (const m of text.matchAll(
    /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b/gi,
  )) {
    const month = MONTHS[m[1].toLowerCase()];
    const day = Number(m[2]);
    if (month && validMonthDay(month, day)) add("date", `${pad(month)}-${pad(day)}`, m[0]);
  }
  for (const m of text.matchAll(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?\b/g)) {
    const month = Number(m[1]);
    const day = Number(m[2]);
    if (validMonthDay(month, day)) add("date", `${pad(month)}-${pad(day)}`, m[0]);
  }
  for (const m of text.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) {
    const month = Number(m[2]);
    const day = Number(m[3]);
    if (validMonthDay(month, day)) add("date", `${pad(month)}-${pad(day)}`, m[0]);
  }
  return facts;
}

export interface ServiceItem {
  name: string;
  price: string;
}

export interface PromotionLike {
  id: string;
  offer_text: string;
  price: string;
  valid_days: string[];
  start_date: string; // YYYY-MM-DD
  end_date: string | null;
  status: "active" | "ended";
}

export interface ProfileLike {
  name: string;
  business_type: string;
  audience: string;
  extra_facts: string;
  services: ServiceItem[];
  address: string;
  booking_link: string;
  /** v4 (Q17, AM4-14): optional business hours and an owner-written call to action. */
  hours?: string;
  cta_text?: string;
}

/** A promotion is usable only while active and inside its dates (FR-31.6). */
export function isPromotionValid(p: PromotionLike, today: string): boolean {
  if (p.status !== "active") return false;
  if (p.start_date > today) return false;
  if (p.end_date && p.end_date < today) return false;
  return true;
}

export interface FactSourceInput {
  profile: ProfileLike;
  promotions: PromotionLike[];
  today: string;
  /** Manual Mode only: the owner's prompt and clarifying answer. */
  ownerPrompt?: string | null;
  clarifyingAnswer?: string | null;
  /** v4 (AM4-15): calendar items inside their window: their text and every date they cover. */
  calendar?: { text: string; dates: string[] }[];
}

export type FactSources = Set<string>;

const key = (f: Pick<Fact, "kind" | "value">) => `${f.kind}:${f.value}`;

function dateToMonthDay(iso: string): string | null {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[2]}-${m[3]}` : null;
}

export function buildFactSources(input: FactSourceInput): FactSources {
  const s: FactSources = new Set();
  const addText = (t: string | null | undefined) => {
    for (const f of extractFacts(t ?? "")) s.add(key(f));
  };
  const p = input.profile;
  addText(p.extra_facts);
  addText(p.name);
  addText(p.audience);
  for (const svc of p.services) {
    addText(svc.name);
    const cents = priceToCents(svc.price) ?? null;
    if (cents) s.add(key({ kind: "price", value: cents }));
    addText(svc.price);
  }
  for (const promo of input.promotions) {
    if (!isPromotionValid(promo, input.today)) continue;
    addText(promo.offer_text);
    const cents = priceToCents(promo.price);
    if (cents) s.add(key({ kind: "price", value: cents }));
    addText(promo.price);
    for (const d of promo.valid_days) {
      const day = WEEKDAYS.find((w) => w === d.toLowerCase());
      if (day) s.add(key({ kind: "weekday", value: day }));
    }
    const start = dateToMonthDay(promo.start_date);
    if (start) s.add(key({ kind: "date", value: start }));
    const end = promo.end_date ? dateToMonthDay(promo.end_date) : null;
    if (end) s.add(key({ kind: "date", value: end }));
  }
  addText(p.hours);
  addText(p.cta_text);
  for (const c of input.calendar ?? []) {
    // A holiday can be named freely, but a date must come from the item.
    addText(c.text);
    for (const d of c.dates) {
      const md = dateToMonthDay(d);
      if (md) s.add(key({ kind: "date", value: md }));
      s.add(key({ kind: "weekday", value: weekdayOf(d) }));
    }
  }
  addText(input.ownerPrompt);
  addText(input.clarifyingAnswer);
  return s;
}

export interface TextField {
  field: string;
  text: string | null | undefined;
}

export interface UnsupportedFact extends Fact {
  field: string;
}

export interface FactCheckResult {
  ok: boolean;
  unsupported: UnsupportedFact[];
}

export function validateFacts(fields: TextField[], sources: FactSources): FactCheckResult {
  const unsupported: UnsupportedFact[] = [];
  for (const { field, text } of fields) {
    for (const f of extractFacts(text ?? "")) {
      if (!sources.has(key(f))) unsupported.push({ ...f, field });
    }
  }
  return { ok: unsupported.length === 0, unsupported };
}

export function describeUnsupported(u: UnsupportedFact[]): string {
  return u.map((f) => `${f.field}: "${f.raw}" (${f.kind}) has no source in the profile, an active promotion, or the owner's words`).join("; ");
}

/** True when text states any price, percentage, weekday, time, or date. Used for steer text (Section 6.3). */
export function containsFacts(text: string): boolean {
  return extractFacts(text).length > 0;
}

export function weekdayOf(iso: string): Weekday {
  const d = new Date(`${iso}T12:00:00Z`);
  return WEEKDAYS[(d.getUTCDay() + 6) % 7];
}
