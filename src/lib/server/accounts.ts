// Single-account mode: this version has exactly one login, which can use every
// part of the app (business pages and the review/ops/registry tools). There is no
// sign-up and there are no account types. The account row is created on first login.
import { hashPassword, randomToken, sha256 } from "./crypto";
import { maybe, newId, q, UserError } from "./db";
import { audit } from "./audit";

export interface User {
  id: string;
  email: string;
}

export const ACCOUNT_EMAIL = "test@rample.ai";
export const ACCOUNT_PASSWORD = "baxatest";

const SESSION_DAYS = 14;

export function normalizeEmail(e: string): string {
  return e.trim().toLowerCase();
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

/** Returns the fixed account, creating it (and its business profile) on first use. */
async function ensureAccount(): Promise<string> {
  const row = await maybe<{ id: string }>("SELECT id FROM users WHERE email = $1", [ACCOUNT_EMAIL]);
  if (row) {
    const hasProfile = await maybe("SELECT id FROM business_profiles WHERE owner_user_id = $1", [row.id]);
    if (!hasProfile) await q("INSERT INTO business_profiles (id, owner_user_id) VALUES ($1,$2)", [newId("b_"), row.id]);
    return row.id;
  }
  try {
    return (await createUser(ACCOUNT_EMAIL, ACCOUNT_PASSWORD)).id;
  } catch (e) {
    // Two first logins at once: the other request created it.
    const again = await maybe<{ id: string }>("SELECT id FROM users WHERE email = $1", [ACCOUNT_EMAIL]);
    if (again) return again.id;
    throw e;
  }
}

/** Only the fixed account can sign in. */
export async function login(emailRaw: string, password: string): Promise<string> {
  if (normalizeEmail(emailRaw) !== ACCOUNT_EMAIL || password !== ACCOUNT_PASSWORD) throw new UserError("Email or password is incorrect.");
  return createSession(await ensureAccount());
}

export async function createSession(userId: string): Promise<string> {
  const token = randomToken();
  await q("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1,$2, now() + interval '" + SESSION_DAYS + " days')", [sha256(token), userId]);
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
