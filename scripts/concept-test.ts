// Offline concept test (PRD v3 build step 4, extended by PRD v4 AM4-17):
// 1. Suggest ideas on 10 sample profiles from several business types (6 candidates, top 3 shown).
// 2. 8 consecutive automatic runs per profile across calendar windows, reporting the
//    distinct concept types used and the count of invented facts (which must be zero).
// Writes a CSV for UI/UX to rate each concept usable or not (target 8 of 10).
import fs from "node:fs";
import { validateFacts } from "../src/lib/core/facts";
import { csvCell, PROFILES, seedBusiness } from "./lib/fixtures";

process.env.PRE_PRODUCTION ??= "false";
const db = await import("../src/lib/server/db");
const { suggestIdeas, selectConceptForRun, conceptToBrief } = await import("../src/lib/server/pipeline/concepts");
const { factSourcesFor } = await import("../src/lib/server/repo");
const { localDate } = await import("../src/lib/core/schedule");
const out = ["business_type,mode,post_date,concept_type,score,calendar_item,hook_idea,goal,facts_used,unsupported_facts,rated_usable_yes_no"];
let invented = 0;
let total = 0;
const typeCounts: string[] = [];
// Dates chosen to cross calendar windows: Valentine's Day, Mother's Day, back to school, Halloween, Thanksgiving, the holidays.
const RUN_DATES = ["2027-02-08", "2027-05-03", "2027-08-09", "2027-10-25", "2027-11-15", "2027-11-22", "2027-12-13", "2027-12-27"];

for (const [i, p] of PROFILES.entries()) {
  const { businessId } = await seedBusiness(p, i);
  try {
    const concepts = await suggestIdeas(businessId, "concept-test");
    const sources = await factSourcesFor(businessId);
    for (const c of concepts) {
      const brief = await conceptToBrief(c);
      const check = validateFacts([{ field: "goal", text: c.goal }, { field: "hook", text: c.hook_idea }, { field: "offer", text: brief.offer }, ...brief.must_include_facts.map((t) => ({ field: "fact", text: t }))], sources);
      if (!check.ok) invented++;
      total++;
      out.push([p.business_type, "suggest", "", c.concept_type, c.score ?? "", c.calendar_ref ?? "", c.hook_idea, c.goal, c.facts_used.join(" "), check.unsupported.map((u) => u.raw).join(" "), ""].map(csvCell).join(","));
    }
    // Promotions in the fixtures run for 30 days from today; extend them across the simulated dates.
    await db.q("UPDATE promotions SET start_date = '2027-01-01', end_date = '2027-12-31' WHERE business_id = $1", [businessId]);
    const types = new Set<string>();
    for (const date of RUN_DATES) {
      const postAt = new Date(`${date}T17:00:00Z`);
      const picked = await selectConceptForRun({ businessId, runId: null, now: new Date(postAt.getTime() - 6 * 3_600_000), postAt });
      const c = picked.concept;
      // Mark it as an automatic video so rotation sees it in the history.
      const projectId = `proj_ct_${i}_${date}`;
      await db.q("INSERT INTO projects (id, business_id, title, origin, concept_id, status) VALUES ($1,$2,'concept test','auto',$3,'complete')", [projectId, businessId, c.id]);
      await db.q("UPDATE concepts SET project_id = $2 WHERE id = $1", [c.id, projectId]);
      types.add(c.concept_type);
      const brief = await conceptToBrief(c, { postAt });
      const postDate = localDate(postAt, "America/Chicago");
      const s = await factSourcesFor(businessId, { today: postDate, calendarDate: postDate });
      const check = validateFacts([{ field: "goal", text: c.goal }, { field: "hook", text: c.hook_idea }, { field: "offer", text: brief.offer }, ...brief.must_include_facts.map((t) => ({ field: "fact", text: t }))], s);
      if (!check.ok) invented++;
      total++;
      out.push([p.business_type, "auto", date, c.concept_type, c.score ?? "", c.calendar_ref ?? "", c.hook_idea, c.goal, c.facts_used.join(" "), check.unsupported.map((u) => u.raw).join(" "), ""].map(csvCell).join(","));
    }
    typeCounts.push(`${p.business_type}: ${types.size} types in ${RUN_DATES.length} runs (${[...types].join(", ")})`);
  } catch (e) {
    out.push([p.business_type, "error", "", "", "", "", String(e).slice(0, 200), "", "", "", ""].map(csvCell).join(","));
  }
}
const file = process.argv[2] ?? "concept-test.csv";
fs.writeFileSync(file, out.join("\n") + "\n");
console.log(typeCounts.join("\n"));
console.log(`${total} concepts from ${PROFILES.length} profiles. Concepts with an invented fact: ${invented} (target 0). Wrote ${file}.`);
await (await db.getDb()).close();
if (invented > 0) process.exitCode = 1;
