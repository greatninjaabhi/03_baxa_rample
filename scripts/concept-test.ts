// Offline concept test (PRD build step 4): runs the concept generator on 10
// sample profiles from several business types. The bar is zero invented facts.
// Writes a CSV for UI/UX to rate each concept usable or not (target 8 of 10).
import fs from "node:fs";
import { validateFacts } from "../src/lib/core/facts";
import { csvCell, PROFILES, seedBusiness } from "./lib/fixtures";

const db = await import("../src/lib/server/db");
const { generateConcepts, conceptToBrief } = await import("../src/lib/server/pipeline/concepts");
const { factSourcesFor } = await import("../src/lib/server/repo");
const out = ["business_type,concept_type,hook_idea,goal,facts_used,unsupported_facts,rated_usable_yes_no"];
let invented = 0;
let total = 0;
for (const [i, p] of PROFILES.entries()) {
  const { businessId } = await seedBusiness(p, i);
  try {
    const concepts = await generateConcepts({ businessId, count: 3, source: "suggest" });
    const sources = await factSourcesFor(businessId);
    for (const c of concepts) {
      const brief = await conceptToBrief(c);
      const check = validateFacts([{ field: "goal", text: c.goal }, { field: "hook", text: c.hook_idea }, { field: "offer", text: brief.offer }], sources);
      if (!check.ok) invented++;
      total++;
      out.push([p.business_type, c.concept_type, c.hook_idea, c.goal, c.facts_used.join(" "), check.unsupported.map((u) => u.raw).join(" "), ""].map(csvCell).join(","));
    }
  } catch (e) {
    out.push([p.business_type, "error", String(e).slice(0, 200), "", "", "", ""].map(csvCell).join(","));
  }
}
const file = process.argv[2] ?? "concept-test.csv";
fs.writeFileSync(file, out.join("\n") + "\n");
console.log(`${total} concepts from ${PROFILES.length} profiles. Concepts with an invented fact: ${invented} (target 0). Wrote ${file}.`);
await (await db.getDb()).close();
if (invented > 0) process.exitCode = 1;
