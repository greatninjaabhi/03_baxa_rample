import { cookies } from "next/headers";
import { logout } from "@/lib/server/accounts";
import { SESSION_COOKIE } from "@/lib/server/auth";

export async function POST(req: Request) {
  const jar = await cookies();
  await logout(jar.get(SESSION_COOKIE)?.value);
  jar.delete(SESSION_COOKIE);
  return Response.redirect(new URL("/login", req.url), 303);
}
