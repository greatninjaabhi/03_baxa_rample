// Provider adapter: Higgsfield is used first; when it refuses a submit (out of
// credits, no key), the same model goes to Pika. Gemini Omni runs on Pika.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rample-providers-"));
Object.assign(process.env, { PGLITE_DIR: "memory://", STORAGE_DIR: path.join(tmp, "storage"), AI_MODE: "mock", APP_SECRET: "test-secret-0123456789" });

const { httpAdapter, isOutOfCredits } = await import("@/lib/server/providers");
const { getRegistry } = await import("@/lib/server/repo");
type Model = Awaited<ReturnType<typeof getRegistry>>[number];
let models: Model[];
const byId = (id: string) => models.find((m) => m.model_id === id)!;
beforeAll(async () => {
  models = await getRegistry();
});

interface Sent { url: string; method: string; headers: Record<string, string>; body: Record<string, unknown> | null }
function stubFetch(answer: (s: Sent) => { status: number; body: unknown }) {
  const sent: Sent[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const s: Sent = { url, method: String(init.method), headers: init.headers as Record<string, string>, body: init.body ? JSON.parse(String(init.body)) : null };
    sent.push(s);
    const a = answer(s);
    return new Response(JSON.stringify(a.body), { status: a.status });
  });
  return sent;
}
const input = (m: Model, duration = 5) => ({ model: m, prompt: "Slow push in", startImagePath: "x.jpg", startImageUrl: "https://media.example/x.jpg", sceneDurationS: duration, aspectRatio: "9:16", idempotencyKey: "scene:attempt:1" });

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.HIGGSFIELD_API_KEY;
  delete process.env.PIKA_API_KEY;
});

describe("Higgsfield models run only on Higgsfield", () => {
  it("uses Higgsfield while it accepts jobs", async () => {
    Object.assign(process.env, { HIGGSFIELD_API_KEY: "id:secret", PIKA_API_KEY: "pk" });
    const sent = stubFetch(() => ({ status: 200, body: { status: "queued", request_id: "hf_1" } }));
    const r = await httpAdapter.submit(input(byId("kling-4-0")));
    expect(r).toMatchObject({ requestId: "hf_1", provider: "higgsfield" });
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe("https://api.higgsfield.ai/kling-video/v4.0/image-to-video");
  });

  it("never sends a Higgsfield model to Pika, even when Higgsfield is out of credits", async () => {
    Object.assign(process.env, { HIGGSFIELD_API_KEY: "id:secret", PIKA_API_KEY: "pk" });
    for (const id of ["kling-4-0", "seedance-2-5", "wan-3-0-prime"]) {
      const sent = stubFetch(() => ({ status: 403, body: { detail: "not_enough_credits" } }));
      await expect(httpAdapter.submit(input(byId(id)))).rejects.toThrow(/higgsfield submit failed \(403\)/);
      expect(sent.every((x) => x.url.includes("higgsfield")), id).toBe(true);
      expect((byId(id).request_config as Record<string, unknown>).backup).toBeUndefined();
      vi.unstubAllGlobals();
    }
  });

  it("is not routable without a Higgsfield key, even with a Pika key", async () => {
    process.env.PIKA_API_KEY = "pk";
    expect(httpAdapter.ready!(byId("seedance-2-5"))).toBe(false);
    await expect(httpAdapter.submit(input(byId("seedance-2-5")))).rejects.toThrow("HIGGSFIELD_API_KEY is not set");
  });

  it("does not poll a Higgsfield model on Pika", async () => {
    process.env.PIKA_API_KEY = "pk";
    expect(await httpAdapter.poll(byId("kling-4-0"), "media_1", "pika")).toMatchObject({ status: "failed" });
    expect(httpAdapter.cost(byId("kling-4-0"), 5)).toBeCloseTo(5 * 0.1257);
  });
});

describe("Gemini Omni 1.2 Flash", () => {
  it("is routable only with a Pika key and sends a 9:16 1080p request", async () => {
    const omni = byId("gemini-omni-1-2-flash");
    process.env.HIGGSFIELD_API_KEY = "id:secret";
    expect(httpAdapter.ready!(omni)).toBe(false);
    process.env.PIKA_API_KEY = "pk";
    expect(httpAdapter.ready!(omni)).toBe(true);
    const sent = stubFetch(() => ({ status: 200, body: { id: "media_9", status: "queued" } }));
    expect(await httpAdapter.submit(input(omni, 7.5))).toMatchObject({ requestId: "media_9", provider: "pika" });
    expect(sent[0].url).toBe("https://api.dev.pika.art/v1/media/google/gemini-omni-1.2-flash/image-to-video");
    expect(sent[0].body).toEqual({ image_urls: ["https://media.example/x.jpg"], prompt: "Slow push in", duration: 8, resolution: "1080p", aspect_ratio: "9:16" });
    expect(httpAdapter.cost(omni, 5)).toBeCloseTo(0.607, 2);
    await expect(httpAdapter.submit(input(omni, 20))).rejects.toThrow("cannot cover 20s");
  });
});

describe("out of credits", () => {
  it("recognises every way the providers say it", () => {
    for (const e of ['higgsfield submit failed (403): {"detail":"not_enough_credits"}', "Insufficient balance", "provider status failed (Your credit balance is too low to complete this request. Please top up your balance and try again.)", "insufficient_balance"])
      expect(isOutOfCredits(e), e).toBe(true);
    for (const e of ["provider status failed", "fake provider failure", "poll 404", null]) expect(isOutOfCredits(e)).toBe(false);
  });

});
