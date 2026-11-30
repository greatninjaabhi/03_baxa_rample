// Standalone worker for deployments with a shared Postgres (DATABASE_URL).
// Set RUN_WORKER_IN_PROCESS=false on the web app when you run this.
import { tick } from "../src/lib/server/jobs";

const interval = Number(process.env.WORKER_INTERVAL_MS ?? 4000);
console.log(`Rample worker: ticking every ${interval}ms`);
for (;;) {
  const r = await tick().catch((e) => (console.error(e), null));
  if (r && Object.values(r).some((n) => n)) console.log(new Date().toISOString(), JSON.stringify(r));
  await new Promise((res) => setTimeout(res, interval));
}
