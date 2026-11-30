// Builds the data Claude receives about a business (as plain data).
import { photoEligibility } from "../../core/automation-rules";
import { todayIso } from "../db";
import type { AssetSummary, BusinessContext } from "../ai";
import { getAssets, getBusiness, validPromotions, type Asset } from "../repo";

export async function businessContext(businessId: string, today = todayIso()): Promise<BusinessContext> {
  const b = await getBusiness(businessId);
  const promos = await validPromotions(businessId, today);
  return {
    name: b.name,
    business_type: b.business_type,
    audience: b.audience,
    extra_facts: b.extra_facts,
    services: b.services,
    tone: b.tone,
    address: b.address,
    booking_link: b.booking_link,
    hours: b.hours,
    phone: b.phone,
    promotions: promos.map((p) => ({ id: p.id, offer_text: p.offer_text, price: p.price, valid_days: p.valid_days, start_date: p.start_date, end_date: p.end_date })),
  };
}

export function summarize(a: Asset): AssetSummary {
  return {
    id: a.id,
    area: a.area,
    angle: a.angle,
    subject: a.subject,
    people_visible: a.people_visible,
    faces_visible: a.faces_visible,
    text_visible: a.text_visible,
    animation_suitability: a.animation_suitability,
    motion_tags: a.motion_tags,
  };
}

/** Eligible photos only: tagged, not low resolution, consent where a customer's face shows. */
export async function eligibleAssetSummaries(businessId: string): Promise<AssetSummary[]> {
  return (await getAssets(businessId)).filter((a) => photoEligibility(a).eligible).map(summarize);
}
