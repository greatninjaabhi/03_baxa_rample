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

describe("Higgsfield first, Pika when Higgsfield is out of credits", () => {
  it("uses Higgsfield while it accepts jobs", async () => {
    Object.assign(process.env, { HIGGSFIELD_API_KEY: "id:secret", PIKA_API_KEY: "pk" });
    const sent = stubFetch(() => ({ status: 200, body: { status: "queued", request_id: "hf_1" } }));
    const r = await httpAdapter.submit(input(byId("kling-4-0")));
    expect(r).toMatchObject({ requestId: "hf_1", provider: "higgsfield" });
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe("https://api.higgsfield.ai/kling-video/v4.0/image-to-video");
  });

  it("sends the same model to Pika when Higgsfield answers 403 (insufficient balance)", async () => {
    Object.assign(process.env, { HIGGSFIELD_API_KEY: "id:secret", PIKA_API_KEY: "pk" });
    const sent = stubFetch((s) => (s.url.includes("higgsfield") ? { status: 403, body: { detail: "Insufficient balance" } } : { status: 200, body: { id: "media_1", status: "queued" } }));
    for (const [id, field] of [["kling-4-0", "image_url"], ["seedance-2-5", "image_url"], ["wan-3-0-prime", "first_frame_url"]] as const) {
      sent.length = 0;
      const r = await httpAdapter.submit(input(byId(id)));
      expect(r.provider, id).toBe("pika");
      expect(r.requestId).toBe("media_1");
      expect(r.note).toContain("403");
      const pika = sent[1];
      expect(pika.url.startsWith("https://api.dev.pika.art/v1/media/")).toBe(true);
      expect(pika.headers.Authorization).toBe("Bearer pk");
      expect(pika.headers["Idempotency-Key"]).toBe("scene:attempt:1:pika");
      expect(pika.body).toMatchObject({ [field]: "https://media.example/x.jpg", prompt: "Slow push in", duration: 5, resolution: "1080p" });
    }
  });

  it("goes straight to Pika when no Higgsfield key is set, and fails clearly when neither is", async () => {
    process.env.PIKA_API_KEY = "pk";
    const sent = stubFetch(() => ({ status: 200, body: { id: "media_2", status: "queued" } }));
    expect(await httpAdapter.submit(input(byId("seedance-2-5")))).toMatchObject({ provider: "pika", requestId: "media_2" });
    expect(sent).toHaveLength(1);
    delete process.env.PIKA_API_KEY;
    await expect(httpAdapter.submit(input(byId("seedance-2-5")))).rejects.toThrow("HIGGSFIELD_API_KEY is not set");
    expect(httpAdapter.ready!(byId("seedance-2-5"))).toBe(false);
  });

  it("does not try Pika when Pika is also out of balance, and reports Higgsfield's refusal", async () => {
    Object.assign(process.env, { HIGGSFIELD_API_KEY: "id:secret", PIKA_API_KEY: "pk" });
    stubFetch((s) => (s.url.includes("higgsfield") ? { status: 403, body: { detail: "Insufficient balance" } } : { status: 403, body: { id: "media_3", status: "failed", error: { code: "insufficient_balance" } } }));
    await expect(httpAdapter.submit(input(byId("kling-4-0")))).rejects.toThrow(/pika submit failed \(403\).*insufficient_balance/);
  });

  it("polls and prices the job on the provider it was sent to", async () => {
    process.env.PIKA_API_KEY = "pk";
    const sent = stubFetch(() => ({ status: 200, body: { id: "media_1", status: "completed", output: { video: { url: "https://api.dev.pika.art/v1/files/v.mp4" } } } }));
    const r = await httpAdapter.poll(byId("kling-4-0"), "media_1", "pika");
    expect(r).toEqual({ status: "succeeded", output: { url: "https://api.dev.pika.art/v1/files/v.mp4" }, credits: undefined });
    expect(sent[0].url).toBe("https://api.dev.pika.art/v1/media/jobs/media_1");
    expect(await httpAdapter.cancel(byId("kling-4-0"), "media_1", "submitted", "pika")).toBe(false);
    expect(httpAdapter.cost(byId("kling-4-0"), 5, "pika")).toBeCloseTo(1.175);
    expect(httpAdapter.cost(byId("kling-4-0"), 5)).toBeCloseTo(5 * 0.1257);
    stubFetch(() => ({ status: 200, body: { id: "media_1", status: "failed", error: { code: "content_moderation" } } }));
    expect(await httpAdapter.poll(byId("kling-4-0"), "media_1", "pika")).toMatchObject({ status: "failed", error: expect.stringContaining("content_moderation") });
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

  it("goes straight to Pika when Higgsfield just ran out, without trying Higgsfield again", async () => {
    Object.assign(process.env, { HIGGSFIELD_API_KEY: "id:secret", PIKA_API_KEY: "pk" });
    const sent = stubFetch(() => ({ status: 200, body: { id: "media_2", status: "queued" } }));
    const r = await httpAdapter.submit({ ...input(byId("kling-4-0")), avoidProviders: ["higgsfield"] });
    expect(r.provider).toBe("pika");
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toContain("pika.art");
  });

  it("still uses Higgsfield for a model with no backup on a key-less Pika", async () => {
    Object.assign(process.env, { HIGGSFIELD_API_KEY: "id:secret" });
    const sent = stubFetch(() => ({ status: 200, body: { status: "queued", request_id: "hf_9" } }));
    const r = await httpAdapter.submit({ ...input(byId("kling-4-0")), avoidProviders: ["higgsfield"] });
    expect(r.provider).toBe("higgsfield");
    expect(sent[0].url).toContain("higgsfield");
  });
});
