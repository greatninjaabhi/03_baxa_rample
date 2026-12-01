// Calls a server action through /api/do/[name] with a plain fetch, so a slow
// action never blocks navigation or other buttons (see that route for why).
import type * as Actions from "@/app/actions";

type ActionMap = typeof Actions;
/** Every action in actions.ts that takes a FormData. */
export type ActionName = { [K in keyof ActionMap]: ActionMap[K] extends (f: FormData) => Promise<unknown> ? K : never }[keyof ActionMap];
export type ActionResult<N extends ActionName> = Awaited<ReturnType<ActionMap[N]>>;

export interface ActionResponse<T = unknown> {
  /** Where the action redirected to (flash messages ride in the query string). */
  location: string | null;
  result?: T | null;
  error?: string;
}

export async function runAction<N extends ActionName>(name: N, data: FormData): Promise<ActionResponse<ActionResult<N>>> {
  try {
    const res = await fetch(`/api/do/${name}`, { method: "POST", body: data, credentials: "same-origin" });
    const body = (await res.json().catch(() => null)) as ActionResponse<ActionResult<N>> | null;
    if (!body) return { location: null, error: res.status === 413 ? "That upload is too large." : "Something went wrong. Please try again." };
    return body;
  } catch {
    return { location: null, error: "Could not reach Rample. Check your connection and try again." };
  }
}

/** The page the browser is on, to tell whether the person navigated away while an action ran. */
export const currentHref = () => `${window.location.pathname}${window.location.search}`;
