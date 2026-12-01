import * as actions from "@/app/actions";

export const maxDuration = 300;
export const dynamic = "force-dynamic";

// Runs a server action from actions.ts for <Form> (src/components/Form.tsx) over a
// plain fetch. Next.js runs server actions inside a React transition, and React
// batches pending transitions, so a slow action used to hold up every tab click
// until it finished. A fetch is not a transition: the rest of the site stays usable.

/** The URL a redirect() inside the action pointed to (digest "NEXT_REDIRECT;type;url;status;"). */
function redirectTarget(e: unknown): string | null {
  const digest = (e as { digest?: unknown } | null)?.digest;
  if (typeof digest !== "string" || !digest.startsWith("NEXT_REDIRECT;")) return null;
  const parts = digest.split(";");
  return parts.slice(2, -2).join(";") || null;
}

function sameOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return false;
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export async function POST(req: Request, ctx: { params: Promise<{ name: string }> }) {
  const { name } = await ctx.params;
  if (!sameOrigin(req)) return Response.json({ error: "Cross-site request refused." }, { status: 403 });
  const fn = (actions as Record<string, unknown>)[name];
  if (!/^[a-zA-Z]+Action$/.test(name) || typeof fn !== "function") return Response.json({ error: "Unknown action." }, { status: 404 });
  const form = await req.formData();
  try {
    const result = await (fn as (f: FormData) => Promise<unknown>)(form);
    return Response.json({ location: null, result: result ?? null });
  } catch (e) {
    const location = redirectTarget(e);
    if (location) return Response.json({ location });
    console.error(`[action ${name}]`, e);
    return Response.json({ error: "Something went wrong. Please try again." }, { status: 500 });
  }
}
