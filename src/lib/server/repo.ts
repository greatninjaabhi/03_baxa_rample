// Shared data access helpers.
import { activeCalendarItems, calendarFactTexts, type CalendarCandidate, type OwnerCalendarItem } from "../core/calendar";
import { buildFactSources, isPromotionValid, type FactSources, type ProfileLike, type PromotionLike } from "../core/facts";
import { photoEligibility, libraryStatus, type AssetLike } from "../core/automation-rules";
import type { RegistryModel } from "../core/router-rules";
import type { AssetEligibility } from "../core/storyboard-rules";
import { maybe, monthKey, one, q, todayIso, type Queryable } from "./db";

export interface Business extends ProfileLike {
  id: string;
  owner_user_id: string;
  brand_colors: string[];
  logo_path: string | null;
  tone: string;
  automatic_mode_setting: "off" | "review_first" | "auto_post";
  monthly_credit_budget: number;
  weekly_video_cap: number;
  paused: boolean;
  autonomy_earned: boolean;
  autopost_revoked: boolean;
  auto_consent_setting: string | null;
  auto_consent_at: Date | null;
  settings_version: number;
  next_run_at: Date | null;
  // v4
  timezone: string;
  post_slots: unknown;
  plan_approval_required: boolean;
  notify_prefs: { approvals?: boolean; problems?: boolean; posted?: boolean };
  notify_email: string;
  hours: string;
  caption_style: unknown;
  music_settings: unknown;
  caption_prefs: unknown;
  voice: unknown;
  phone: string;
  cta_text: string;
  retry_kind: string | null;
  retry_count: number;
  qa_manual: boolean;
}

export interface Asset extends AssetLike {
  business_id: string;
  original_path: string;
  crop_path: string;
  thumb_path: string;
  width: number;
  height: number;
  orientation: string;
  angle: string | null;
  subject: string;
  people_visible: boolean;
  faces_visible: boolean;
  text_visible: boolean;
  quality_issues: string[];
  motion_tags: string[];
  rights_confirmed: boolean;
  disabled: boolean;
  created_at: Date;
}

export interface Promotion extends PromotionLike {
  business_id: string;
}

export async function getBusiness(id: string): Promise<Business> {
  return one<Business>("SELECT * FROM business_profiles WHERE id = $1", [id]);
}

export async function getPromotions(businessId: string): Promise<Promotion[]> {
  return q<Promotion>("SELECT * FROM promotions WHERE business_id = $1 ORDER BY created_at DESC", [businessId]);
}

export async function validPromotions(businessId: string, today = todayIso()): Promise<Promotion[]> {
  return (await getPromotions(businessId)).filter((p) => isPromotionValid(p, today));
}

export async function getAssets(businessId: string): Promise<Asset[]> {
  return q<Asset>("SELECT * FROM assets WHERE business_id = $1 AND deleted_at IS NULL ORDER BY created_at", [businessId]);
}

export async function assetEligibility(businessId: string): Promise<AssetEligibility[]> {
  return (await getAssets(businessId)).map((a) => {
    const e = photoEligibility(a);
    return { id: a.id, eligible: e.eligible, reason: e.reason, text_visible: Boolean(a.text_visible) };
  });
}

export async function getLibraryStatus(businessId: string) {
  return libraryStatus(await getAssets(businessId));
}

export async function getRegistry(db?: Queryable): Promise<RegistryModel[]> {
  const sql = "SELECT * FROM model_registry ORDER BY model_id";
  return (db ? db.query<RegistryModel>(sql) : q<RegistryModel>(sql)).then((rows) =>
    rows.map((r) => ({ ...r, evaluated_on: r.evaluated_on ? String(r.evaluated_on).slice(0, 10) : null })),
  );
}

export async function registryMeta(): Promise<{ global_version: number; reevaluation_window_days: number; autopost_global_enabled: boolean }> {
  return one("SELECT * FROM registry_meta WHERE id = 1");
}

export async function getPins(): Promise<{ shot_type: string; model_id: string; fallback_model_id: string | null }[]> {
  return q("SELECT shot_type, model_id, fallback_model_id FROM model_pins");
}

export async function creditsUsedThisMonth(businessId: string, now = new Date()): Promise<number> {
  const row = await maybe<{ credits_used: number }>("SELECT credits_used FROM budget_ledger WHERE business_id = $1 AND month = $2", [businessId, monthKey(now)]);
  return Number(row?.credits_used ?? 0);
}

export async function budgetRemaining(businessId: string, now = new Date()): Promise<number> {
  const b = await getBusiness(businessId);
  return Math.round((Number(b.monthly_credit_budget) - (await creditsUsedThisMonth(businessId, now))) * 100) / 100;
}

/** Records spend in the monthly ledger (the budget resets each calendar month). */
export async function addSpend(businessId: string, credits: number, now = new Date()): Promise<void> {
  if (!credits) return;
  const b = await getBusiness(businessId);
  await q(
    `INSERT INTO budget_ledger (business_id, month, credits_used, credits_remaining) VALUES ($1, $2, $3::numeric, $4::numeric - $3::numeric)
     ON CONFLICT (business_id, month) DO UPDATE SET credits_used = budget_ledger.credits_used + $3::numeric,
       credits_remaining = $4::numeric - (budget_ledger.credits_used + $3::numeric)`,
    [businessId, monthKey(now), credits, Number(b.monthly_credit_budget)],
  );
}

export interface Steer {
  id: string;
  business_id: string;
  direction: string;
  start_date: string;
  end_date: string;
  status: "active" | "ended";
}

export async function activeSteer(businessId: string, today = todayIso()): Promise<Steer | null> {
  const s = await maybe<Steer>("SELECT * FROM steers WHERE business_id = $1 AND status = 'active'", [businessId]);
  if (!s) return null;
  if (s.end_date < today) {
    await q("UPDATE steers SET status = 'ended' WHERE id = $1", [s.id]);
    return null;
  }
  return s.start_date <= today ? s : null;
}

export async function getOwnerCalendar(businessId: string): Promise<OwnerCalendarItem[]> {
  return q<OwnerCalendarItem>("SELECT * FROM calendar_items WHERE business_id = $1 ORDER BY start_date", [businessId]);
}

export async function mutedBuiltins(businessId: string): Promise<string[]> {
  return (await q<{ builtin_id: string }>("SELECT builtin_id FROM calendar_mutes WHERE business_id = $1", [businessId])).map((r) => r.builtin_id);
}

/** Calendar items inside their window for a post on `postDate` (AM4-15). */
export async function calendarFor(businessId: string, postDate: string): Promise<CalendarCandidate[]> {
  const b = await getBusiness(businessId);
  return activeCalendarItems({ businessType: b.business_type, mutedBuiltinIds: await mutedBuiltins(businessId), ownerItems: await getOwnerCalendar(businessId), postDate });
}

export async function factSourcesFor(
  businessId: string,
  opts: { ownerPrompt?: string | null; clarifyingAnswer?: string | null; today?: string; calendarDate?: string | null } = {},
): Promise<FactSources> {
  const today = opts.today ?? todayIso();
  // Calendar items are a fact source, the same way promotions are, inside their window.
  const calendar = calendarFactTexts(await calendarFor(businessId, opts.calendarDate ?? today));
  return buildFactSources({
    profile: await getBusiness(businessId),
    promotions: await getPromotions(businessId),
    today,
    ownerPrompt: opts.ownerPrompt,
    clarifyingAnswer: opts.clarifyingAnswer,
    calendar,
  });
}

export async function liveConnection(businessId: string): Promise<{ id: string; status: string; encrypted_token: string; external_account_id: string; username: string; expires_at: Date | null } | null> {
  return maybe("SELECT * FROM social_connections WHERE business_id = $1 AND platform = 'instagram' AND status <> 'disconnected'", [businessId]);
}
