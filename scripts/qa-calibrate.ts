// Visual QA calibration (PRD v4 AM4-8), outside npm test. Runs the real Claude
// vision check on labeled clips and reports the false-negative rate (bad clips
// that pass). Target: at most 10 percent (a proposal). Label at least 30 clips.
//
// Input: a CSV with columns clip,photo,label,subject where clip and photo are
// file paths and label is "good" or "bad" (judged by a person).
// Usage: ANTHROPIC_API_KEY=... npm run qa-calibrate -- labels.csv qa-calibration.csv
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const [input, output = "qa-calibration.csv"] = process.argv.slice(2);
if (!input || !process.env.ANTHROPIC_API_KEY) {
  console.error("Usage: ANTHROPIC_API_KEY=... npm run qa-calibrate -- labels.csv [out.csv]");
  process.exit(1);
}
process.env.AI_MODE = "live";
process.env.PGLITE_DIR ??= "memory://";

const { getAi } = await import("../src/lib/server/ai");
const { qaInputs } = await import("../src/lib/server/pipeline/qa");
const { sceneVerdict } = await import("../src/lib/core/visual-qa");
const { probe } = await import("../src/lib/server/media/ffmpeg");

const rows = fs.readFileSync(input, "utf8").trim().split("\n").slice(1).map((l) => l.split(","));
const out = ["clip,label,fidelity,issues,verdict,notes"];
let bad = 0;
let badPassed = 0;
let good = 0;
let goodFailed = 0;
for (const [clip, photo, label, subject] of rows) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rample-cal-"));
  try {
    const d = (await probe(clip)).durationS ?? 3;
    const x = await qaInputs(clip, photo, d, dir, 1);
    const r = await getAi().visualQa({ scenes: [{ scene_order: 1, subject: subject ?? "", sourceJpegBase64: x.source, framesJpegBase64: x.frames }] });
    const s = r.scenes[0];
    const verdict = sceneVerdict({ fidelity: s.fidelity, issues: s.issues });
    if (label.trim() === "bad") {
      bad++;
      if (verdict === "pass") badPassed++;
    } else {
      good++;
      if (verdict === "fail") goodFailed++;
    }
    out.push([clip, label, s.fidelity, s.issues.join(" "), verdict, `"${s.notes.replace(/"/g, '""')}"`].join(","));
  } catch (e) {
    out.push([clip, label, "", "", "error", `"${String(e).slice(0, 200)}"`].join(","));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
fs.writeFileSync(output, out.join("\n") + "\n");
const fnr = bad ? badPassed / bad : 0;
console.log(`${rows.length} clips (${bad} bad, ${good} good). False negatives (bad clips that pass): ${badPassed}/${bad} = ${(fnr * 100).toFixed(1)}% (target at most 10%). Good clips failed: ${goodFailed}/${good}. Wrote ${output}.`);
if (rows.length < 30) console.log("Label at least 30 clips before enabling the gate for real customers.");
process.exitCode = fnr <= 0.1 ? 0 : 1;
