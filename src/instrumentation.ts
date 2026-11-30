// Starts the in-process job runner so pipelines advance without an open page.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { config } = await import("./lib/server/config");
  // Off on Vercel unless RUN_WORKER_IN_PROCESS says otherwise: serverless functions do not keep a loop alive.
  if (!config.workerInProcess) return;
  const { startLoop } = await import("./lib/server/jobs");
  startLoop();
}
