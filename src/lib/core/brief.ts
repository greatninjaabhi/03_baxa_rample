// The brief keeps the concept's facts and a real call to action (PRD v4 AM4-14).
// must_include_facts is built in code from the concept's facts_used, as typed
// entries, and the call to action is derived from the profile.
import { daysText, shortAddress } from "./details";

export interface TypedFact {
  ref: string;
  kind: "service" | "promotion" | "calendar" | "booking" | "address" | "profile";
  text: string;
}

export interface BriefFactContext {
  services: { name: string; price: string }[];
  promotions: { id: string; offer_text: string; price: string; valid_days: string[]; start_date: string; end_date: string | null }[];
  calendar: { id: string; name: string; start: string; end: string; kind?: string }[];
  booking_link: string;
  address: string;
  extra_facts: string;
  hours: string;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Nov 27" from YYYY-MM-DD (never a weekday, so it adds no unsupported fact). */
export function shortDate(iso: string): string {
  const [, m, d] = iso.split("-").map(Number);
  return `${MONTHS[m - 1]} ${d}`;
}

export function dateRangeText(start: string, end: string | null): string {
  if (!end || end === start) return shortDate(start);
  return `${shortDate(start)} to ${shortDate(end)}`;
}

export function buildTypedFacts(factsUsed: string[], ctx: BriefFactContext, opts: { conceptType: string }): TypedFact[] {
  const out: TypedFact[] = [];
  const add = (f: TypedFact) => {
    if (!out.some((x) => x.ref === f.ref)) out.push(f);
  };
  for (const ref of factsUsed) {
    const [kind, ...rest] = ref.split(":");
    const val = rest.join(":");
    if (kind === "service") {
      const s = ctx.services.find((x) => x.name.toLowerCase() === val.toLowerCase());
      if (s) add({ ref, kind: "service", text: s.price ? `${s.name}: $${s.price}` : s.name });
    } else if (kind === "promotion") {
      const p = ctx.promotions.find((x) => x.id === val);
      if (p) {
        const parts = [p.offer_text];
        if (p.price && !p.offer_text.includes(p.price)) parts.push(`$${p.price}`);
        if (p.valid_days.length) parts.push(`valid ${daysText(p.valid_days)}`);
        if (p.end_date) parts.push(`until ${shortDate(p.end_date)}`);
        add({ ref, kind: "promotion", text: parts.join(", ") });
      }
    } else if (kind === "calendar") {
      const c = ctx.calendar.find((x) => x.id === val);
      // Seasons are named without dates; holidays and events carry their dates from the item.
      if (c) add({ ref, kind: "calendar", text: c.kind === "season" ? c.name : `${c.name}: ${dateRangeText(c.start, c.end)}` });
    } else if (kind === "profile") {
      if (val === "booking_link" && ctx.booking_link) add({ ref, kind: "booking", text: "Book online: link in bio" });
      else if (val === "address" && ctx.address) add({ ref, kind: "address", text: ctx.address });
      else if (val === "hours" && ctx.hours) add({ ref, kind: "profile", text: ctx.hours });
      else if (val === "extra_facts" && ctx.extra_facts) add({ ref, kind: "profile", text: ctx.extra_facts.slice(0, 200) });
    }
  }
  // A location spotlight always carries the address.
  if (opts.conceptType === "location_spotlight" && ctx.address) add({ ref: "profile:address", kind: "address", text: ctx.address });
  return out;
}

/**
 * The call to action from the profile, in order: booking link, phone, address,
 * otherwise "Visit us". No time words such as "today": a post can go out days
 * after the run. An owner override (cta_text) wins and is fact-checked.
 */
export function deriveCta(p: { booking_link: string; phone: string; address: string; cta_text: string }): string {
  if (p.cta_text.trim()) return p.cta_text.trim().slice(0, 90);
  if (p.booking_link.trim()) return "Book online, link in bio";
  if (p.phone.trim()) return `Call ${p.phone.trim()}`.slice(0, 90);
  if (p.address.trim()) return `Visit us at ${shortAddress(p.address)}`.slice(0, 90);
  return "Visit us";
}
