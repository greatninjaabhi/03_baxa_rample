// Single-account mode: this version has exactly one login, which can use every part of
// the app (business pages and the review/ops/registry tools). There is no sign-up and
// there are no account types. The sign-in comes only from the ACCOUNT_EMAIL and
// ACCOUNT_PASSWORD environment variables (never from the code); without both, nobody can
// sign in. The account row is created on first login.
import { hashPassword, randomToken, sha256, safeEqual, verifyPassword } from "./crypto";
import { maybe, newId, q, UserError } from "./db";
import { audit } from "./audit";

export interface User {
  id: string;
  email: string;
}

/** Shortest ACCOUNT_PASSWORD accepted. A shorter one disables sign-in rather than allowing a weak login. */
export const MIN_PASSWORD_LENGTH = 12;

const SESSION_DAYS = 14;

export function normalizeEmail(e: string): string {
  return e.trim().toLowerCase();
}

/**
 * The one account's sign-in, from ACCOUNT_EMAIL and ACCOUNT_PASSWORD. Null (sign-in
 * disabled) when either is missing or the password is shorter than MIN_PASSWORD_LENGTH.
 */
export function accountCredentials(env: NodeJS.ProcessEnv = process.env): { email: string; password: string } | null {
  const email = normalizeEmail(env.ACCOUNT_EMAIL ?? "");
  const password = env.ACCOUNT_PASSWORD ?? "";
  if (!email || password.length < MIN_PASSWORD_LENGTH) return null;
  return { email, password };
}

/** Creates an account with its business profile. Used for the fixed account and by tests and harnesses. */
export async function createUser(emailRaw: string, password: string): Promise<User> {
  const email = normalizeEmail(emailRaw);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new UserError("Enter a valid email address.");
  if (await maybe("SELECT id FROM users WHERE email = $1", [email])) throw new UserError("An account with this email already exists.");
  const id = newId("u_");
  await q("INSERT INTO users (id, email, password_hash, role) VALUES ($1,$2,$3,'owner')", [id, email, hashPassword(password)]);
  await q("INSERT INTO business_profiles (id, owner_user_id) VALUES ($1,$2)", [newId("b_"), id]);
  await audit(id, "account.created", "user", id, {});
  return { id, email };
}

/**
 * Returns the one account, creating it (and its business profile) on first use. When
 * ACCOUNT_EMAIL changes, the existing account is renamed, so its business and videos stay.
 */
async function ensureAccount(email: string, password: string): Promise<string> {
  const row =
    (await maybe<{ id: string; email: string; password_hash: string }>("SELECT id, email, password_hash FROM users WHERE email = $1", [email])) ??
    (await maybe<{ id: string; email: string; password_hash: string }>("SELECT id, email, password_hash FROM users ORDER BY created_at LIMIT 1"));
  if (row) {
    if (row.email !== email) await q("UPDATE users SET email = $2 WHERE id = $1", [row.id, email]);
    if (!verifyPassword(password, row.password_hash)) {
      // The password was changed: every session made with the old one ends.
      await q("UPDATE users SET password_hash = $2 WHERE id = $1", [row.id, hashPassword(password)]);
      await q("DELETE FROM sessions WHERE user_id = $1", [row.id]);
    }
    const hasProfile = await maybe("SELECT id FROM business_profiles WHERE owner_user_id = $1", [row.id]);
    if (!hasProfile) await q("INSERT INTO business_profiles (id, owner_user_id) VALUES ($1,$2)", [newId("b_"), row.id]);
    return row.id;
  }
  try {
    return (await createUser(email, password)).id;
  } catch (e) {
    // Two first logins at once: the other request created it.
    const again = await maybe<{ id: string }>("SELECT id FROM users WHERE email = $1", [email]);
    if (again) return again.id;
    throw e;
  }
}

/** Only the configured account can sign in. Compared in constant time. */
export async function login(emailRaw: string, password: string): Promise<string> {
  const creds = accountCredentials();
  if (!creds) {
    console.error(`[accounts] Sign-in is disabled: set ACCOUNT_EMAIL and ACCOUNT_PASSWORD (${MIN_PASSWORD_LENGTH}+ characters).`);
    throw new UserError("Sign-in is not set up on this server yet.");
  }
  const emailOk = safeEqual(sha256(normalizeEmail(emailRaw)), sha256(creds.email));
  const passwordOk = safeEqual(sha256(password), sha256(creds.password));
  if (!emailOk || !passwordOk) throw new UserError("Email or password is incorrect.");
  return createSession(await ensureAccount(creds.email, creds.password));
}

export async function createSession(userId: string): Promise<string> {
  const token = randomToken();
  await q("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + ($3 || ' days')::interval)", [sha256(token), userId, String(SESSION_DAYS)]);
  // Expired sessions are cleared as new ones are made.
  await q("DELETE FROM sessions WHERE expires_at < now()");
  return token;
}

export async function userForSession(token: string | undefined | null): Promise<User | null> {
  if (!token) return null;
  return maybe<User>(
    "SELECT u.id, u.email FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = $1 AND s.expires_at > now()",
    [sha256(token)],
  );
}

export async function logout(token: string | undefined | null): Promise<void> {
  if (token) await q("DELETE FROM sessions WHERE token_hash = $1", [sha256(token)]);
}

export async function businessIdForUser(userId: string): Promise<string> {
  const row = await maybe<{ id: string }>("SELECT id FROM business_profiles WHERE owner_user_id = $1", [userId]);
  if (!row) throw new UserError("No business profile for this account.");
  return row.id;
}
