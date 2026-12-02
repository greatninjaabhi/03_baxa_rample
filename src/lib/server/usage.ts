// API cost tracking in US dollars. Video renders are priced from each model's
// cost_per_second (Higgsfield's published per-second rates) and stored on
// render_jobs; Claude calls are priced from token usage and stored in
// api_usage, attributed to the project (or concept batch) that made them.
import { AsyncLocalStorage } from "node:async_hooks";
import { maybe, newId, q } from "./db";

export interface UsageScope {
  businessId: string | null;
  projectId?: string | null;
  /** Concept generation runs before a project exists; its cost is shared by the concepts it produced. */
  usageGroup?: string | null;
}

const scope = new AsyncLocalStorage<UsageScope>();

export function withUsageScope<T>(s: UsageScope, fn: () => Promise<T>): Promise<T> {
  return scope.run(s, fn);
}

/** Runs fn with Claude usage attributed to this project. */
export async function inProjectScope<T>(projectId: string, fn: () => Promise<T>): Promise<T> {
  const p = await maybe<{ business_id: string }>("SELECT business_id FROM projects WHERE id = $1", [projectId]);
  return scope.run({ businessId: p?.business_id ?? null, projectId }, fn);
}

// USD per million tokens (Anthropic first-party API rates). Cache writes are
// 1.25x input for the 5-minute TTL and 2x for the 1-hour TTL.
interface Price {
  input: number;
  output: number;
  cacheRead: number;
}
const CLAUDE_PRICES: Record<string, Price> = {
  "claude-fable-5-2": { input: 8, output: 40, cacheRead: 0.2 },
  "claude-mythos-5-2": { input: 8, output: 40, cacheRead: 0.2 },
  "claude-fable-5-1": { input: 10, output: 50, cacheRead: 1 },
  "claude-fable-5": { input: 10, output: 50, cacheRead: 1 },
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2 },
  "claude-opus-5": { input: 5, output: 25, cacheRead: 0.5 },
  "claude-opus-4-8": { input: 5, output: 25, cacheRead: 0.5 },
  "claude-opus-4-7": { input: 5, output: 25, cacheRead: 0.5 },
  "claude-opus-4-6": { input: 5, output: 25, cacheRead: 0.5 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1 },
  "claude-sonnet-5": { input: 2, output: 10, cacheRead: 0.2 },
  "claude-sonnet-4-6": { input: 3, output: 15, cacheRead: 0.3 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01 },
  "claude-haiku-4-5": { input: 1, output: 5, cacheRead: 0.1 },
};
const DEFAULT_PRICE = CLAUDE_PRICES["claude-opus-5-5"];

export function claudePrice(model: string | null | undefined): Price {
  if (!model) return DEFAULT_PRICE;
  return CLAUDE_PRICES[model] ?? CLAUDE_PRICES[model.replace(/-\d{8}$/, "")] ?? DEFAULT_PRICE;
}

interface TokenFields {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  cache_creation?: { ephemeral_5m_input_tokens?: number | null; ephemeral_1h_input_tokens?: number | null } | null;
}

export interface TokenCounts extends TokenFields {
  model: string | null;
}

export function claudeCostUsd(t: TokenCounts): number {
  const p = claudePrice(t.model);
  const write1h = Number(t.cache_creation?.ephemeral_1h_input_tokens ?? 0);
  const write5m = t.cache_creation ? Number(t.cache_creation.ephemeral_5m_input_tokens ?? 0) : Number(t.cache_creation_input_tokens ?? 0);
  const usd =
    (Number(t.input_tokens) * p.input +
      Number(t.output_tokens) * p.output +
      Number(t.cache_read_input_tokens ?? 0) * p.cacheRead +
      write5m * p.input * 1.25 +
      write1h * p.input * 2) /
    1_000_000;
  return Math.round(usd * 1_000_000) / 1_000_000;
}

interface ResponseLike {
  model: string;
  usage: TokenFields & { iterations?: (TokenFields & { type: string; model?: string | null })[] | null };
}

/**
 * Splits a response's usage by the model that ran each part. When a server-side
 * fallback served the request, usage.iterations holds one entry per model.
 */
export function usageParts(res: ResponseLike): TokenCounts[] {
  const its = (res.usage.iterations ?? []).filter((i) => i.type === "message" || i.type === "fallback_message");
  if (its.length) return its.map((i) => ({ ...i, model: i.model ?? res.model }));
  return [{ ...res.usage, model: res.model }];
}

/** Records one Claude call's cost against the current scope. Never throws. */
export async function recordClaudeUsage(res: ResponseLike, purpose: string): Promise<void> {
  try {
    const s = scope.getStore();
    for (const part of usageParts(res)) {
      await q(
        `INSERT INTO api_usage (id, business_id, project_id, usage_group, service, model, purpose, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd)
         VALUES ($1,$2,$3,$4,'claude',$5,$6,$7,$8,$9,$10,$11)`,
        [
          newId("use_"), s?.businessId ?? null, s?.projectId ?? null, s?.usageGroup ?? null, part.model ?? res.model, purpose,
          Number(part.input_tokens), Number(part.output_tokens), Number(part.cache_read_input_tokens ?? 0), Number(part.cache_creation_input_tokens ?? 0),
          claudeCostUsd(part),
        ],
      );
    }
  } catch (e) {
    console.warn("[usage] could not record Claude usage:", String(e));
  }
}

// USD per character of ElevenLabs text-to-speech, keyed by model like the Claude
// table. These are proposals from ElevenLabs' published plan pricing; check the
// account's real rate before relying on the numbers.
const VOICE_PRICES: Record<string, number> = {
  eleven_multilingual_v2: 0.0003,
  eleven_v3: 0.0003,
  eleven_turbo_v2_5: 0.00015,
  eleven_flash_v2_5: 0.00015,
};
export function voicePricePerChar(model: string | null | undefined): number {
  return (model ? VOICE_PRICES[model] : undefined) ?? VOICE_PRICES.eleven_multilingual_v2;
}

/** Records one billed ElevenLabs call (AM4-13). Never throws. */
export async function recordVoiceUsage(input: { model: string; characters: number; businessId?: string | null; projectId?: string | null }): Promise<void> {
  try {
    const s = scope.getStore();
    const cost = Math.round(input.characters * voicePricePerChar(input.model) * 1_000_000) / 1_000_000;
    await q(
      `INSERT INTO api_usage (id, business_id, project_id, usage_group, service, model, purpose, characters, cost_usd)
       VALUES ($1,$2,$3,$4,'elevenlabs',$5,'voiceover',$6,$7)`,
      [newId("use_"), input.businessId ?? s?.businessId ?? null, input.projectId ?? s?.projectId ?? null, s?.usageGroup ?? null, input.model, input.characters, cost],
    );
  } catch (e) {
    console.warn("[usage] could not record voice usage:", String(e));
  }
}

export interface ProjectCost {
  video: number;
  claude: number;
  voice: number;
  total: number;
}

/** Dollar cost per project: successful renders, plus Claude calls (including its share of concept generation). */
export async function projectCosts(projectIds: string[]): Promise<Map<string, ProjectCost>> {
  const out = new Map<string, ProjectCost>(projectIds.map((id) => [id, { video: 0, claude: 0, voice: 0, total: 0 }]));
  if (!projectIds.length) return out;
  // A concept batch's Claude cost is shared by its selected or shown concepts only,
  // so unchosen candidates do not distort it (AM4-17).
  const rows = await q<{ project_id: string; video: string; claude: string; voice: string }>(
    `SELECT p.id AS project_id,
       (SELECT COALESCE(SUM(r.credits_used), 0) FROM render_jobs r WHERE r.project_id = p.id AND r.status = 'succeeded')
       + (SELECT COALESCE(SUM(m.cost_usd), 0) FROM music_tracks m WHERE m.project_id = p.id AND m.source = 'generated') AS video,
       (SELECT COALESCE(SUM(u.cost_usd), 0) FROM api_usage u WHERE u.project_id = p.id AND u.service <> 'elevenlabs')
       + COALESCE((SELECT (SELECT SUM(u.cost_usd) FROM api_usage u WHERE u.usage_group = c.usage_group AND u.service <> 'elevenlabs')
                          / NULLIF((SELECT COUNT(*) FROM concepts c2 WHERE c2.usage_group = c.usage_group AND (c2.selected OR c2.shown)), 0)
                   FROM concepts c WHERE c.id = p.concept_id AND c.usage_group IS NOT NULL), 0) AS claude,
       (SELECT COALESCE(SUM(u.cost_usd), 0) FROM api_usage u WHERE u.project_id = p.id AND u.service = 'elevenlabs') AS voice
     FROM projects p WHERE p.id = ANY($1::text[])`,
    [projectIds],
  );
  for (const r of rows) {
    const video = Number(r.video);
    const claude = Number(r.claude);
    const voice = Number(r.voice);
    out.set(r.project_id, { video, claude, voice, total: video + claude + voice });
  }
  return out;
}

export function fmtUsd(n: number): string {
  if (n > 0 && n < 0.01) return "<$0.01";
  return `$${n.toFixed(2)}`;
}
