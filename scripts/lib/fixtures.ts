// Shared setup for the offline harnesses: an in-memory database and sample
// businesses from several industries with generated placeholder photos.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rample-harness-"));
process.env.PGLITE_DIR ??= "memory://";
process.env.STORAGE_DIR ??= path.join(tmp, "storage");

export interface SampleProfile {
  name: string;
  business_type: string;
  audience: string;
  services: { name: string; price: string }[];
  extra_facts: string;
  booking_link: string;
  promotion?: { offer_text: string; price: string; valid_days: string[] };
}

export const PROFILES: SampleProfile[] = [
  { name: "Fresh Fades", business_type: "barbershop", audience: "local men", services: [{ name: "Fade", price: "30" }], extra_facts: "Open until 7pm on weekdays.", booking_link: "https://book.example/fades", promotion: { offer_text: "$25 fades on Tuesdays", price: "25", valid_days: ["tuesday"] } },
  { name: "Rise Bakery", business_type: "bakery", audience: "commuters and families", services: [{ name: "Sourdough loaf", price: "8" }], extra_facts: "Fresh bread every morning at 7am.", booking_link: "", promotion: { offer_text: "Half-price pastries after 3pm", price: "", valid_days: [] } },
  { name: "Still Point Yoga", business_type: "yoga studio", audience: "beginners and busy professionals", services: [{ name: "Drop-in class", price: "20" }], extra_facts: "Classes for all levels.", booking_link: "https://book.example/yoga" },
  { name: "Petal & Stem", business_type: "florist", audience: "gift buyers", services: [{ name: "Seasonal bouquet", price: "45" }], extra_facts: "Same-day delivery in town.", booking_link: "" },
  { name: "Glow Nail Bar", business_type: "nail salon", audience: "young professionals", services: [{ name: "Gel manicure", price: "35" }], extra_facts: "", booking_link: "https://book.example/nails", promotion: { offer_text: "20% off gel manicures this week", price: "", valid_days: [] } },
  { name: "Bean There", business_type: "coffee shop", audience: "students and remote workers", services: [{ name: "Latte", price: "5" }], extra_facts: "Free wifi.", booking_link: "" },
  { name: "Iron Works Gym", business_type: "gym", audience: "adults getting back into fitness", services: [{ name: "Monthly membership", price: "49" }], extra_facts: "Open 5am to 11pm.", booking_link: "https://book.example/gym" },
  { name: "Paws Grooming", business_type: "pet groomer", audience: "dog owners", services: [{ name: "Full groom", price: "60" }], extra_facts: "", booking_link: "https://book.example/paws" },
  { name: "Ink & Needle", business_type: "tattoo studio", audience: "first-time clients", services: [{ name: "Consultation", price: "0" }], extra_facts: "Walk-ins welcome on Saturdays.", booking_link: "" },
  { name: "Corner Bike Shop", business_type: "bike repair shop", audience: "commuters", services: [{ name: "Tune-up", price: "75" }], extra_facts: "", booking_link: "https://book.example/bikes", promotion: { offer_text: "$60 tune-ups through Friday", price: "60", valid_days: [] } },
];

const PHOTO_NAMES = ["storefront", "sign", "interior", "chair", "products", "finished", "waiting"];

export async function seedBusiness(p: SampleProfile, i: number): Promise<{ businessId: string; ownerId: string }> {
  const db = await import("../../src/lib/server/db");
  const { createUser } = await import("../../src/lib/server/accounts");
  const { uploadPhoto } = await import("../../src/lib/server/pipeline/assets");
  const owner = await createUser(`owner${i}@example.com`, "harness-password-123");
  const { id: businessId } = await db.one<{ id: string }>("SELECT id FROM business_profiles WHERE owner_user_id = $1", [owner.id]);
  await db.q("UPDATE business_profiles SET name=$2, business_type=$3, audience=$4, services=$5, extra_facts=$6, booking_link=$7 WHERE id=$1", [
    businessId, p.name, p.business_type, p.audience, JSON.stringify(p.services), p.extra_facts, p.booking_link,
  ]);
  if (p.promotion) {
    await db.q("INSERT INTO promotions (id, business_id, offer_text, price, valid_days, start_date, end_date) VALUES ($1,$2,$3,$4,$5,CURRENT_DATE - 1, CURRENT_DATE + 30)", [
      `promo_${i}`, businessId, p.promotion.offer_text, p.promotion.price, JSON.stringify(p.promotion.valid_days),
    ]);
  }
  for (const [k, n] of PHOTO_NAMES.entries()) {
    const f = path.join(tmp, `${i}-${n}.jpg`);
    execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=1600x1200:rate=1", "-vf", `hue=h=${k * 50}`, "-frames:v", "1", f]);
    await uploadPhoto({ businessId, actor: owner.id, filename: `${n}.jpg`, data: fs.readFileSync(f), rightsConfirmed: true, customerFace: false, consent: false });
  }
  return { businessId, ownerId: owner.id };
}

export function csvCell(v: unknown): string {
  const s = String(v ?? "");
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
