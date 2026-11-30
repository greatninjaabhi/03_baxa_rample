// Provider adapter (PRD Section 4): one interface (submit, poll, cancel, cost)
// wraps the Higgsfield API (Kling 4.0, Seedance 2.5, Wan 3.0 Prime); every registry model plugs in the same way.
// Calls are direct REST from the server; Claude never sees these.
import { billedDuration, type RegistryModel } from "../../core/router-rules";

export interface SubmitInput {
  model: RegistryModel;
  prompt: string;
  startImagePath: string; // storage path of the 1080x1920 crop
  startImageUrl: string; // short-lived public URL for the provider
  sceneDurationS: number;
  aspectRatio: string;
  idempotencyKey: string;
}

export type PollResult =
  | { status: "pending" }
  | { status: "succeeded"; output: { storagePath?: string; url?: string }; credits?: number }
  | { status: "failed"; error: string };

export interface ProviderAdapter {
  submit(input: SubmitInput): Promise<{ requestId: string }>;
  poll(model: RegistryModel, requestId: string): Promise<PollResult>;
  /** Returns true when the provider accepted the cancel. */
  cancel(model: RegistryModel, requestId: string, jobStatus: string): Promise<boolean>;
  cost(model: RegistryModel, sceneDurationS: number): number;
}

const cost = (model: RegistryModel, d: number) => {
  const b = billedDuration(model, d);
  return b === null ? 0 : Math.round(b * Number(model.cost_per_second) * 10000) / 10000;
};

// ---------- HTTP adapter driven by each model's request_config ----------
interface RequestConfig {
  submit: { method: string; path: string; id_path: string; body: Record<string, unknown> };
  poll: { method: string; path: string; status_path: string; output_path: string; credits_path?: string; success: string[]; failure: string[] };
  cancel: { method: string; path: string; only_when?: string[] } | null;
}

function providerEnv(provider: string) {
  if (provider === "higgsfield")
    return {
      base: process.env.HIGGSFIELD_API_BASE ?? "https://api.higgsfield.ai",
      headers: { [process.env.HIGGSFIELD_AUTH_HEADER ?? "Authorization"]: `${process.env.HIGGSFIELD_AUTH_PREFIX ?? "Key "}${process.env.HIGGSFIELD_API_KEY ?? ""}` },
    };
  return {
    base: process.env.PIKA_API_BASE ?? "https://api.pika.art",
    headers: { [process.env.PIKA_AUTH_HEADER ?? "Authorization"]: `${process.env.PIKA_AUTH_PREFIX ?? "Bearer "}${process.env.PIKA_API_KEY ?? ""}` },
  };
}

export function getPath(obj: unknown, p: string): unknown {
  return p.split(".").reduce<unknown>((o, k) => (o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined), obj);
}

export function fillTemplate(v: unknown, vars: Record<string, string | number>): unknown {
  if (typeof v === "string") {
    const whole = v.match(/^\{\{(\w+)\}\}$/);
    if (whole && whole[1] in vars) return vars[whole[1]];
    return v.replace(/\{\{(\w+)\}\}/g, (_, k) => String(vars[k] ?? ""));
  }
  if (Array.isArray(v)) return v.map((x) => fillTemplate(x, vars));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fillTemplate(x, vars)]));
  return v;
}

async function call(provider: string, method: string, p: string, body?: unknown, extraHeaders: Record<string, string> = {}) {
  const env = providerEnv(provider);
  const res = await fetch(`${env.base}${p}`, {
    method,
    headers: { ...env.headers, "Content-Type": "application/json", Accept: "application/json", ...extraHeaders },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  return { ok: res.ok, status: res.status, json };
}

export const httpAdapter: ProviderAdapter = {
  async submit(input) {
    if (input.model.provider === "higgsfield" && !process.env.HIGGSFIELD_API_KEY) throw new Error("HIGGSFIELD_API_KEY is not set");
    if (input.model.provider === "pika" && !process.env.PIKA_API_KEY) throw new Error("PIKA_API_KEY is not set");
    const rc = input.model.request_config as unknown as RequestConfig;
    const duration = billedDuration(input.model, input.sceneDurationS);
    if (duration === null) throw new Error(`${input.model.model_id} cannot cover ${input.sceneDurationS}s`);
    const vars = { prompt: input.prompt, start_image_url: input.startImageUrl, duration, aspect_ratio: input.aspectRatio };
    const r = await call(input.model.provider, rc.submit.method, String(fillTemplate(rc.submit.path, vars)), fillTemplate(rc.submit.body, vars), { "Idempotency-Key": input.idempotencyKey });
    if (!r.ok) throw new Error(`${input.model.provider} submit failed (${r.status}): ${JSON.stringify(r.json).slice(0, 300)}`);
    const id = getPath(r.json, rc.submit.id_path);
    if (!id) throw new Error(`${input.model.provider} returned no request id`);
    return { requestId: String(id) };
  },
  async poll(model, requestId) {
    const rc = model.request_config as unknown as RequestConfig;
    const r = await call(model.provider, rc.poll.method, String(fillTemplate(rc.poll.path, { id: requestId })));
    if (!r.ok) return r.status >= 500 ? { status: "pending" } : { status: "failed", error: `poll ${r.status}` };
    const status = String(getPath(r.json, rc.poll.status_path) ?? "").toLowerCase();
    if (rc.poll.success.includes(status)) {
      const url = getPath(r.json, rc.poll.output_path);
      if (!url) return { status: "failed", error: "provider finished without an output URL" };
      const credits = rc.poll.credits_path ? Number(getPath(r.json, rc.poll.credits_path)) : NaN;
      return { status: "succeeded", output: { url: String(url) }, credits: Number.isFinite(credits) ? credits : undefined };
    }
    if (rc.poll.failure.includes(status)) return { status: "failed", error: `provider status ${status}` };
    return { status: "pending" };
  },
  async cancel(model, requestId, jobStatus) {
    const rc = model.request_config as unknown as RequestConfig;
    // Pika documents no cancel endpoint; Higgsfield cancels only queued jobs.
    if (!rc.cancel) return false;
    const providerState = jobStatus === "submitted" ? "queued" : jobStatus;
    if (rc.cancel.only_when && !rc.cancel.only_when.includes(providerState)) return false;
    const r = await call(model.provider, rc.cancel.method, String(fillTemplate(rc.cancel.path, { id: requestId })));
    return r.ok;
  },
  cost,
};

let adapter: ProviderAdapter = httpAdapter;

/** Every scene is rendered by a real video model; there is no mock media mode. */
export function getAdapter(): ProviderAdapter {
  return adapter;
}

/** Test seam only: lets the test suite substitute a fake provider. Not used by the app. */
export function setAdapter(a: ProviderAdapter): void {
  adapter = a;
}
