// Request-scoped auth helpers for pages and server actions.
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { businessIdForUser, userForSession, type User } from "./accounts";

export const SESSION_COOKIE = "rample_session";

export async function currentUser(): Promise<User | null> {
  const jar = await cookies();
  return userForSession(jar.get(SESSION_COOKIE)?.value);
}

/** Any signed-in user (there is one account) with its business. */
export async function requireUser(): Promise<{ user: User; businessId: string }> {
  const user = await currentUser();
  if (!user) redirect("/login");
  return { user, businessId: await businessIdForUser(user.id) };
}

/** Any signed-in user, for the review, registry and ops tools. */
export async function requireSignedIn(): Promise<User> {
  const user = await currentUser();
  if (!user) redirect("/login");
  return user;
}

export async function setSessionCookie(token: string): Promise<void> {
  const jar = await cookies();
  jar.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 60 * 60 * 24 * 14,
  });
}

/** The request comes from a page on this site (the Origin header matches the host). */
export function sameOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return false;
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}
