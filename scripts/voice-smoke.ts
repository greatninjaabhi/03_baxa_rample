// Live ElevenLabs smoke test (PRD v4 Section 7.4), outside npm test: one real
// call, then checks the audio length and the recorded cost.
// Usage: ELEVENLABS_API_KEY=... npm run voice-smoke
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

if (!process.env.ELEVENLABS_API_KEY) {
  console.error("Set ELEVENLABS_API_KEY to run the live voice smoke test.");
  process.exit(1);
}
process.env.PGLITE_DIR ??= "memory://";
process.env.STORAGE_DIR ??= fs.mkdtempSync(path.join(os.tmpdir(), "rample-voice-"));
process.env.VOICE_BUILTIN = "off";

const db = await import("../src/lib/server/db");
const { synthesize } = await import("../src/lib/server/voice");
const { normalizeVoice } = await import("../src/lib/server/voice/settings");
const { remainingCharacters } = await import("../src/lib/server/voice/elevenlabs");
await db.getDb();
const text = "Fresh fades all week. Book online, link in bio.";
console.log(`Characters left on the account: ${await remainingCharacters() ?? "unknown"}`);
const r = await synthesize({ text, voice: normalizeVoice({}), businessId: "smoke", sceneId: "smoke", maxDurationMs: 6000, provider: "elevenlabs" });
const cost = await db.q<{ characters: number; cost_usd: number }>("SELECT characters, cost_usd FROM api_usage WHERE service = 'elevenlabs'");
console.log(`Audio: ${r.durationMs} ms, ${r.characters} characters, word timing: ${r.words ? `${r.words.length} words` : "none"}`);
console.log(`Recorded cost: ${cost.map((c) => `${c.characters} chars = $${Number(c.cost_usd).toFixed(4)}`).join(", ")}`);
const ok = r.durationMs > 1000 && r.durationMs <= 6000 && cost.length >= 1 && Number(cost[0].characters) === text.length;
console.log(ok ? "PASS" : "FAIL");
await (await db.getDb()).close();
process.exitCode = ok ? 0 : 1;
