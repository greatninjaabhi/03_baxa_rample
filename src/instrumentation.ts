// Starts the in-process job runner so pipelines advance without an open page.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.RUN_WORKER_IN_PROCESS === "false") return;
  const { startLoop } = await import("./lib/server/jobs");
  startLoop();
}
