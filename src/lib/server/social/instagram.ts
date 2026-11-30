// Publish adapter (PRD Section 8.2): connect, publish, check status, check
// limits, disconnect. Instagram first; the same interface takes other platforms.
// Live mode uses the Instagram API with Instagram Login (professional accounts only).
import { config } from "../config";
import { newId } from "../db";

export interface ConnectedAccount {
  token: string;
  expiresAt: Date | null;
  accountId: string;
  username: string;
  accountType: string;
  scopes: string[];
}

export type ContainerStatus = "IN_PROGRESS" | "FINISHED" | "ERROR" | "EXPIRED" | "PUBLISHED";

export interface PublishAdapter {
  platform: "instagram";
  authorizeUrl(state: string): string;
  exchangeCode(code: string): Promise<ConnectedAccount>;
  checkAccount(token: string): Promise<{ healthy: boolean; professional: boolean; accountType: string; username: string }>;
  publishingLimit(token: string, accountId: string): Promise<{ used: number; total: number }>;
  createContainer(i: { token: string; accountId: string; videoUrl: string; caption: string; isAiGenerated: true }): Promise<string>;
  containerStatus(token: string, containerId: string): Promise<{ status: ContainerStatus; detail?: string }>;
  publish(token: string, accountId: string, containerId: string): Promise<string>;
  permalink(token: string, mediaId: string): Promise<string | null>;
}

export const isProfessional = (accountType: string) => ["BUSINESS", "MEDIA_CREATOR", "CREATOR"].includes(accountType.toUpperCase());

const graph = () => `https://graph.instagram.com/${process.env.IG_GRAPH_VERSION ?? "v23.0"}`;
const redirectUri = () => `${config.appUrl}/api/instagram/callback`;

async function igFetch(url: string, init?: RequestInit): Promise<any> {
  const res = await fetch(url, init);
  const j = await res.json().catch(() => ({}));
  if (!res.ok || j.error) throw new Error(`Instagram API error ${res.status}: ${j.error?.message ?? JSON.stringify(j).slice(0, 200)}`);
  return j;
}

export const liveInstagram: PublishAdapter = {
  platform: "instagram",
  authorizeUrl(state) {
    const p = new URLSearchParams({
      client_id: process.env.INSTAGRAM_APP_ID ?? "",
      redirect_uri: redirectUri(),
      response_type: "code",
      scope: "instagram_business_basic,instagram_business_content_publish",
      state,
    });
    return `https://www.instagram.com/oauth/authorize?${p}`;
  },
  async exchangeCode(code) {
    const form = new URLSearchParams({
      client_id: process.env.INSTAGRAM_APP_ID ?? "",
      client_secret: process.env.INSTAGRAM_APP_SECRET ?? "",
      grant_type: "authorization_code",
      redirect_uri: redirectUri(),
      code,
    });
    const short = await igFetch("https://api.instagram.com/oauth/access_token", { method: "POST", body: form });
    const long = await igFetch(
      `https://graph.instagram.com/access_token?${new URLSearchParams({ grant_type: "ig_exchange_token", client_secret: process.env.INSTAGRAM_APP_SECRET ?? "", access_token: short.access_token })}`,
    );
    const me = await igFetch(`${graph()}/me?${new URLSearchParams({ fields: "user_id,username,account_type", access_token: long.access_token })}`);
    return {
      token: long.access_token,
      expiresAt: long.expires_in ? new Date(Date.now() + Number(long.expires_in) * 1000) : null,
      accountId: String(me.user_id ?? short.user_id),
      username: String(me.username ?? ""),
      accountType: String(me.account_type ?? ""),
      scopes: ["instagram_business_basic", "instagram_business_content_publish"],
    };
  },
  async checkAccount(token) {
    try {
      const me = await igFetch(`${graph()}/me?${new URLSearchParams({ fields: "user_id,username,account_type", access_token: token })}`);
      return { healthy: true, professional: isProfessional(String(me.account_type ?? "")), accountType: String(me.account_type ?? ""), username: String(me.username ?? "") };
    } catch {
      return { healthy: false, professional: false, accountType: "", username: "" };
    }
  },
  async publishingLimit(token, accountId) {
    const j = await igFetch(`${graph()}/${accountId}/content_publishing_limit?${new URLSearchParams({ fields: "quota_usage,config", access_token: token })}`);
    const d = j.data?.[0] ?? {};
    return { used: Number(d.quota_usage ?? 0), total: Number(d.config?.quota_total ?? 50) };
  },
  async createContainer({ token, accountId, videoUrl, caption, isAiGenerated }) {
    const body = new URLSearchParams({ media_type: "REELS", video_url: videoUrl, caption, access_token: token });
    body.set(process.env.IG_AI_FLAG_PARAM ?? "is_ai_generated", String(isAiGenerated));
    const j = await igFetch(`${graph()}/${accountId}/media`, { method: "POST", body });
    return String(j.id);
  },
  async containerStatus(token, containerId) {
    const j = await igFetch(`${graph()}/${containerId}?${new URLSearchParams({ fields: "status_code,status", access_token: token })}`);
    return { status: String(j.status_code ?? "IN_PROGRESS") as ContainerStatus, detail: j.status };
  },
  async publish(token, accountId, containerId) {
    const j = await igFetch(`${graph()}/${accountId}/media_publish`, { method: "POST", body: new URLSearchParams({ creation_id: containerId, access_token: token }) });
    return String(j.id);
  },
  async permalink(token, mediaId) {
    const j = await igFetch(`${graph()}/${mediaId}?${new URLSearchParams({ fields: "permalink", access_token: token })}`).catch(() => null);
    return j?.permalink ?? null;
  },
};

/** Mock Instagram used when no Meta app is configured. Records what would be posted. */
const g = globalThis as unknown as { __mockIg?: { posts: { accountId: string; videoUrl: string; caption: string; isAiGenerated: boolean }[]; containers: Map<string, { checks: number; videoUrl: string; caption: string; isAiGenerated: boolean }> } };
export function mockIgState() {
  g.__mockIg ??= { posts: [], containers: new Map() };
  return g.__mockIg;
}

export const mockInstagram: PublishAdapter = {
  platform: "instagram",
  authorizeUrl(state) {
    return `/marketing/connect-mock?state=${encodeURIComponent(state)}`;
  },
  async exchangeCode(code) {
    // code carries the username in mock mode, e.g. "fresh_fades" or "personal:me".
    const personal = code.startsWith("personal:");
    const username = code.replace(/^personal:/, "") || "demo_business";
    return { token: `mock-token-${username}`, expiresAt: new Date(Date.now() + 60 * 86_400_000), accountId: `mock_${username}`, username, accountType: personal ? "PERSONAL" : "BUSINESS", scopes: ["instagram_business_basic", "instagram_business_content_publish"] };
  },
  async checkAccount(token) {
    const healthy = token.startsWith("mock-token-") && !token.endsWith("-expired");
    return { healthy, professional: healthy, accountType: "BUSINESS", username: token.replace("mock-token-", "") };
  },
  async publishingLimit(_token, accountId) {
    return { used: mockIgState().posts.filter((p) => p.accountId === accountId).length, total: 100 };
  },
  async createContainer({ videoUrl, caption, isAiGenerated }) {
    const id = newId("ctr_");
    mockIgState().containers.set(id, { checks: 0, videoUrl, caption, isAiGenerated });
    return id;
  },
  // Stateless on purpose: on serverless hosts each request can run in a different
  // instance, so a demo container is always finished and publishable. The in-memory
  // record is only a convenience for tests that run in one process.
  async containerStatus(_token, containerId) {
    const c = mockIgState().containers.get(containerId);
    if (c) c.checks += 1;
    return { status: containerId.startsWith("ctr_") ? "FINISHED" : "EXPIRED" };
  },
  async publish(_token, accountId, containerId) {
    if (!containerId.startsWith("ctr_")) throw new Error("container expired");
    const c = mockIgState().containers.get(containerId);
    mockIgState().posts.push({ accountId, videoUrl: c?.videoUrl ?? "", caption: c?.caption ?? "", isAiGenerated: c?.isAiGenerated ?? true });
    return newId("igmedia_");
  },
  async permalink(_token, mediaId) {
    return `https://www.instagram.com/reel/${mediaId.slice(-11)}/`;
  },
};

export function getPublishAdapter(): PublishAdapter {
  return config.socialMode === "live" ? liveInstagram : mockInstagram;
}
