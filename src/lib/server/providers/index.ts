// Provider adapter (PRD Section 4): one interface (submit, poll, cancel, cost)
// wraps the Higgsfield API (Kling 4.0, Seedance 2.5, Wan 3.0 Prime) and the Pika API (Gemini Omni,
// and the same three models as a backup when Higgsfield is out of credits).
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
  /** Providers known to be out of credits right now: go straight to the model's backup when it has one. */
  avoidProviders?: string[];
}

/** A provider error that means the account has no credits left (not a problem with this one clip). */
export function isOutOfCredits(error: string | null | undefined): boolean {
  return /not_enough_credits|insufficient[_ ]balance|credit balance is too low|top up your balance|out of credits/i.test(error ?? "");
}

export type PollResult =
  | { status: "pending" }
  | { status: "succeeded"; output: { storagePath?: string; url?: string }; credits?: number }
  | { status: "failed"; error: string };

export interface ProviderAdapter {
  /** Submits to the model's own provider, or to its backup when the provider refuses (for example, out of credits). */
  submit(input: SubmitInput): Promise<{ requestId: string; provider?: string; note?: string }>;
  /** `provider` is the one the job was actually sent to (the backup after a switch). */
  poll(model: RegistryModel, requestId: string, provider?: string): Promise<PollResult>;
  /** Returns true when the provider accepted the cancel. */
  cancel(model: RegistryModel, requestId: string, jobStatus: string, provider?: string): Promise<boolean>;
  cost(model: RegistryModel, sceneDurationS: number, provider?: string): number;
  /** False when no API key is set for the model's provider or its backup, so routing skips it. */
  ready?(model: RegistryModel): boolean;
  /** The other provider that can run this model, when it has a key. */
  backupProvider?(model: RegistryModel): string | null;
}

// ---------- HTTP adapter driven by each model's request_config ----------
interface CallConfig {
  submit: { method: string; path: string; id_path: string; body: Record<string, unknown>; failure_status_path?: string };
  poll: { method: string; path: string; status_path: string; output_path: string; credits_path?: string; success: string[]; failure: string[] };
  cancel: { method: string; path: string; only_when?: string[] } | null;
}
interface RequestConfig extends CallConfig {
  /** The same model on another provider, used when the main provider refuses a submit. */
  backup?: CallConfig & { provider: string; cost_per_second: number };
}

const KEY_ENV: Record<string, string> = { higgsfield: "HIGGSFIELD_API_KEY", pika: "PIKA_API_KEY" };
export const hasKey = (provider: string) => Boolean(process.env[KEY_ENV[provider] ?? ""]?.trim());

/** The request config for the provider a job is (or would be) sent to. */
function configFor(model: RegistryModel, provider = model.provider): CallConfig | null {
  const rc = model.request_config as unknown as RequestConfig;
  if (provider === model.provider) return rc;
  return rc.backup?.provider === provider ? rc.backup : null;
}

const cost = (model: RegistryModel, d: number, provider = model.provider) => {
  const b = billedDuration(model, d);
  const rc = model.request_config as unknown as RequestConfig;
  const perSecond = provider !== model.provider && rc.backup?.provider === provider ? rc.backup.cost_per_second : model.cost_per_second;
  return b === null ? 0 : Math.round(b * Number(perSecond) * 10000) / 10000;
};

function providerEnv(provider: string) {
  if (provider === "higgsfield")
    return {
      base: process.env.HIGGSFIELD_API_BASE ?? "https://api.higgsfield.ai",
      headers: { [process.env.HIGGSFIELD_AUTH_HEADER ?? "Authorization"]: `${process.env.HIGGSFIELD_AUTH_PREFIX ?? "Key "}${process.env.HIGGSFIELD_API_KEY ?? ""}` },
    };
  return {
    base: process.env.PIKA_API_BASE || "https://api.dev.pika.art",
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

/** A plain call to the Pika API (music composition and other non-video operations). */
export async function pikaRequest(method: string, path: string, body?: unknown, idempotencyKey?: string) {
  if (!hasKey("pika")) throw new Error("PIKA_API_KEY is not set");
  return call("pika", method, path, body, idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {});
}

/** The provider answered and turned the submit down (out of credits, bad key, model blocked, queue full...). */
export class SubmitRefused extends Error {}

async function submitTo(provider: string, rc: CallConfig, input: SubmitInput): Promise<string> {
  if (!hasKey(provider)) throw new SubmitRefused(`${KEY_ENV[provider] ?? provider} is not set`);
  const duration = billedDuration(input.model, input.sceneDurationS);
  if (duration === null) throw new Error(`${input.model.model_id} cannot cover ${input.sceneDurationS}s`);
  const vars = { prompt: input.prompt, start_image_url: input.startImageUrl, duration, aspect_ratio: input.aspectRatio };
  const r = await call(provider, rc.submit.method, String(fillTemplate(rc.submit.path, vars)), fillTemplate(rc.submit.body, vars), {
    // A refused submit can replay on its key, so each provider gets its own.
    "Idempotency-Key": provider === input.model.provider ? input.idempotencyKey : `${input.idempotencyKey}:${provider}`,
  });
  const detail = JSON.stringify(r.json).slice(0, 300);
  if (!r.ok) throw new SubmitRefused(`${provider} submit failed (${r.status}): ${detail}`);
  // Some providers answer a refused submit with a job that is already failed.
  const state = String(getPath(r.json, rc.poll.status_path) ?? "").toLowerCase();
  if (state && rc.poll.failure.includes(state)) throw new SubmitRefused(`${provider} refused the submit: ${detail}`);
  const id = getPath(r.json, rc.submit.id_path);
  if (!id) throw new Error(`${provider} returned no request id`);
  return String(id);
}

export const httpAdapter: ProviderAdapter = {
  async submit(input) {
    const rc = input.model.request_config as unknown as RequestConfig;
    // The main provider just ran out of credits: do not spend a submit (and an attempt) finding that out again.
    if (input.avoidProviders?.includes(input.model.provider) && rc.backup && hasKey(rc.backup.provider)) {
      const requestId = await submitTo(rc.backup.provider, rc.backup, input);
      return { requestId, provider: rc.backup.provider, note: `${input.model.provider} is out of credits; sent to ${rc.backup.provider}` };
    }
    try {
      return { requestId: await submitTo(input.model.provider, rc, input), provider: input.model.provider };
    } catch (e) {
      // Higgsfield out of credits (or otherwise refusing): send the same model to its backup provider.
      if (!(e instanceof SubmitRefused) || !rc.backup || !hasKey(rc.backup.provider)) throw e;
      const requestId = await submitTo(rc.backup.provider, rc.backup, input);
      return { requestId, provider: rc.backup.provider, note: `${input.model.provider} refused (${e.message.slice(0, 200)}); sent to ${rc.backup.provider}` };
    }
  },
  async poll(model, requestId, provider) {
    const rc = configFor(model, provider);
    if (!rc) return { status: "failed", error: `no ${provider} config for ${model.model_id}` };
    const r = await call(provider ?? model.provider, rc.poll.method, String(fillTemplate(rc.poll.path, { id: requestId })));
    if (!r.ok) return r.status >= 500 || r.status === 429 ? { status: "pending" } : { status: "failed", error: `poll ${r.status}` };
    const status = String(getPath(r.json, rc.poll.status_path) ?? "").toLowerCase();
    if (rc.poll.success.includes(status)) {
      const url = getPath(r.json, rc.poll.output_path);
      if (!url) return { status: "failed", error: "provider finished without an output URL" };
      const credits = rc.poll.credits_path ? Number(getPath(r.json, rc.poll.credits_path)) : NaN;
      return { status: "succeeded", output: { url: String(url) }, credits: Number.isFinite(credits) && credits > 0 ? credits : undefined };
    }
    if (rc.poll.failure.includes(status)) {
      const why = getPath(r.json, "error.code") ?? getPath(r.json, "error");
      return { status: "failed", error: `provider status ${status}${why ? ` (${String(typeof why === "object" ? JSON.stringify(why) : why).slice(0, 200)})` : ""}` };
    }
    return { status: "pending" };
  },
  async cancel(model, requestId, jobStatus, provider) {
    const rc = configFor(model, provider);
    // Pika documents no cancel endpoint; Higgsfield cancels only queued jobs.
    if (!rc?.cancel) return false;
    const providerState = jobStatus === "submitted" ? "queued" : jobStatus;
    if (rc.cancel.only_when && !rc.cancel.only_when.includes(providerState)) return false;
    const r = await call(provider ?? model.provider, rc.cancel.method, String(fillTemplate(rc.cancel.path, { id: requestId })));
    return r.ok;
  },
  cost,
  backupProvider(model) {
    const rc = model.request_config as unknown as RequestConfig;
    return rc.backup && hasKey(rc.backup.provider) ? rc.backup.provider : null;
  },
  ready(model) {
    const rc = model.request_config as unknown as RequestConfig;
    return hasKey(model.provider) || Boolean(rc.backup && hasKey(rc.backup.provider));
  },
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
