// Test-only stand-in for the video providers, so the end-to-end test never
// calls Higgsfield or spends credits. The app itself has no mock media mode.
import fs from "node:fs";
import path from "node:path";
import { billedDuration } from "@/lib/core/router-rules";
import { newId } from "@/lib/server/db";
import { ffmpeg, tmpDir } from "@/lib/server/media/ffmpeg";
import { httpAdapter, type ProviderAdapter } from "@/lib/server/providers";
import { localPath, putLocalFile } from "@/lib/server/storage";

/** Model ids listed here fail at the provider, to exercise the fallback path. */
export const failingModels = new Set<string>();
/** Model ids listed here act as if Higgsfield is out of credits: the job goes to the Pika backup. */
export const backupModels = new Set<string>();
/** Model ids listed here are accepted by Higgsfield and then fail because the account has no credits. */
export const brokeModels = new Set<string>();

export const fakeProvider: ProviderAdapter = {
  async submit(input) {
    const requestId = newId("fake_");
    if (failingModels.has(input.model.model_id)) return { requestId: `${requestId}_fail` };
    if (brokeModels.has(input.model.model_id) && !input.avoidProviders?.includes(input.model.provider)) return { requestId: `${requestId}_broke` };
    const switched = backupModels.has(input.model.model_id) || (brokeModels.has(input.model.model_id) && input.avoidProviders?.includes(input.model.provider));
    const dir = tmpDir("rample-fake-");
    try {
      const out = path.join(dir, "clip.mp4");
      const d = billedDuration(input.model, input.sceneDurationS) ?? input.sceneDurationS;
      await ffmpeg([
        "-loop", "1", "-framerate", "30", "-t", String(d), "-i", await localPath(input.startImagePath),
        "-vf", "scale=720:1280,format=yuv420p", "-t", String(d), "-c:v", "libx264", "-preset", "veryfast", "-crf", "30", "-an", out,
      ]);
      await putLocalFile(`fake-renders/${requestId}.mp4`, out);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
    return switched ? { requestId, provider: "pika", note: "higgsfield refused (403)" } : { requestId };
  },
  async poll(model, requestId, provider) {
    if (requestId.endsWith("_broke")) return { status: "failed", error: "provider status failed (Your credit balance is too low to complete this request. Please top up your balance and try again.)" };
    if (requestId.endsWith("_fail")) return { status: "failed", error: `fake provider failure for ${model.model_id}` };
    if (backupModels.has(model.model_id) && provider !== "pika") return { status: "failed", error: "polled the wrong provider" };
    return { status: "succeeded", output: { storagePath: `fake-renders/${requestId}.mp4` } };
  },
  async cancel() {
    return true;
  },
  cost: httpAdapter.cost,
  backupProvider: (m) => (m.provider === "higgsfield" ? "pika" : null),
};
