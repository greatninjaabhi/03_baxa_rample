// Offline router test (PRD build step 3): 30 varied prompts through brief,
// storyboard, and routing. No rendering and no credits. Writes a CSV for UI/UX
// to grade each pick agree or disagree. Uses Claude when ANTHROPIC_API_KEY is set.
import fs from "node:fs";
import { csvCell, PROFILES, seedBusiness } from "./lib/fixtures";

const PROMPTS = [
  "$25 Tuesday Fade special", "Show off our new chairs", "Beard trims are back", "Welcome new clients",
  "Half-price pastries after 3pm", "Fresh sourdough every morning", "Our cozy corner for coffee and a croissant",
  "Beginner yoga that feels calm", "Show the studio at sunrise", "Drop-in classes all week",
  "Seasonal bouquets for the weekend", "Behind the scenes of arranging flowers", "Same-day delivery in town",
  "20% off gel manicures this week", "Close-up of nail art", "Relaxing chairs and soft light",
  "Latte art in slow motion", "A quiet place to work", "Show off the espresso machine",
  "Get back into fitness", "Tour of the weights area", "Early morning workouts",
  "Fluffy dogs after a full groom", "Gentle grooming for nervous pups", "Book a groom online",
  "First tattoo consultations", "Walk-ins welcome on Saturdays", "Show the artist at work (no faces)",
  "$60 tune-ups through Friday", "Inside our repair bench",
];

const out = ["prompt,business_type,scene,shot_type,tags_photo_area,duration_s,model_id,confidence,source,flagged,reason,fallback,grade_agree_or_disagree"];
const db = await import("../src/lib/server/db");
const sb = await import("../src/lib/server/pipeline/storyboard");
const businesses: string[] = [];
for (const [i, p] of PROFILES.entries()) businesses.push((await seedBusiness(p, i)).businessId);
let n = 0;
for (const [i, prompt] of PROMPTS.entries()) {
  const bi = Math.min(PROFILES.length - 1, Math.floor(i / 3));
  const businessId = businesses[bi];
  try {
    const p = await sb.createManualProject({ businessId, actor: "router-test", prompt });
    if (p.clarifying_question) await sb.answerClarifying(p.id, businessId, "router-test", "No end date");
    const v = await sb.generateStoryboard(p.id, "router-test");
    const rows = await db.q<any>(
      `SELECT s.scene_order, s.shot_type, a.area, s.duration_s, d.model_id, d.confidence, d.source, d.flagged, d.reason, d.fallback
       FROM router_decisions d JOIN scenes s ON s.id = d.scene_id JOIN assets a ON a.id = s.background_asset_id WHERE d.storyboard_version_id = $1 ORDER BY s.scene_order`,
      [v.id],
    );
    for (const r of rows) {
      out.push([prompt, PROFILES[bi].business_type, r.scene_order, r.shot_type, r.area, r.duration_s, r.model_id, r.confidence, r.source, r.flagged, r.reason, r.fallback.join(" "), ""].map(csvCell).join(","));
      n++;
    }
  } catch (e) {
    out.push([prompt, PROFILES[bi].business_type, "", "", "", "", "", "", "error", "", String(e).slice(0, 200), "", ""].map(csvCell).join(","));
  }
}
const file = process.argv[2] ?? "router-test.csv";
fs.writeFileSync(file, out.join("\n") + "\n");
console.log(`${PROMPTS.length} prompts, ${n} routed scenes. Wrote ${file}. Fill the last column with agree or disagree; the target is 85% agree.`);
await (await db.getDb()).close();
