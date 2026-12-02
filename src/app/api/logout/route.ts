import { cookies } from "next/headers";
import { logout } from "@/lib/server/accounts";
import { sameOrigin, SESSION_COOKIE } from "@/lib/server/auth";

export async function POST(req: Request) {
  // Only this site's own sign-out button may sign someone out.
  if (!sameOrigin(req)) return new Response("Cross-site request refused.", { status: 403 });
  const jar = await cookies();
  await logout(jar.get(SESSION_COOKIE)?.value);
  jar.delete(SESSION_COOKIE);
  return Response.redirect(new URL("/login", req.url), 303);
}
