// Database access: Supabase Postgres (DATABASE_URL) or embedded PGlite for local
// development and tests (PRD Section 4).
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

export type Row = Record<string, any>;

export interface Queryable {
  query<T = Row>(sql: string, params?: unknown[]): Promise<T[]>;
}

export interface Db extends Queryable {
  exec(sql: string): Promise<void>;
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

const NUMERIC = 1700;
const INT8 = 20;
const DATE = 1082;

async function createPglite(dataDir: string): Promise<Db> {
  const { PGlite, types } = await import("@electric-sql/pglite");
  if (dataDir !== "memory://") fs.mkdirSync(dataDir, { recursive: true });
  const pg = new PGlite(dataDir === "memory://" ? undefined : dataDir);
  void types;
  // Parsers are passed per query (the constructor option is not applied by PGlite).
  const opts = { parsers: { [NUMERIC]: (v: string) => Number(v), [INT8]: (v: string) => Number(v), [DATE]: (v: string) => v } };
  await pg.waitReady;
  // PGlite runs one statement at a time; serialize callers so a transaction
  // never interleaves with another query.
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = chain.then(fn, fn);
    chain = next.catch(() => undefined);
    return next;
  };
  return {
    query: <T>(sql: string, params: unknown[] = []) => serial(async () => (await pg.query<T>(sql, params, opts)).rows),
    exec: (sql: string) => serial(async () => void (await pg.exec(sql))),
    tx: <T>(fn: (q: Queryable) => Promise<T>) =>
      serial(() =>
        pg.transaction(async (t) => fn({ query: async <R>(sql: string, params: unknown[] = []) => (await t.query<R>(sql, params, opts)).rows })),
      ),
    close: () => pg.close(),
  };
}

async function createPg(url: string): Promise<Db> {
  const pgmod = await import("pg");
  const pgns = (pgmod as any).default ?? pgmod;
  pgns.types.setTypeParser(NUMERIC, (v: string) => Number(v));
  pgns.types.setTypeParser(INT8, (v: string) => Number(v));
  pgns.types.setTypeParser(DATE, (v: string) => v);
  const pool = new pgns.Pool({ connectionString: url, max: Number(process.env.DATABASE_POOL_MAX ?? 5) });
  return {
    query: async <T>(sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows as T[],
    exec: async (sql: string) => void (await pool.query(sql)),
    tx: async <T>(fn: (q: Queryable) => Promise<T>) => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const out = await fn({ query: async <R>(sql: string, params: unknown[] = []) => (await client.query(sql, params)).rows as R[] });
        await client.query("COMMIT");
        return out;
      } catch (e) {
        await client.query("ROLLBACK");
        throw e;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}

function migrationsDir(): string {
  return process.env.MIGRATIONS_DIR ?? path.join(process.cwd(), "db", "migrations");
}

export async function migrate(db: Db): Promise<string[]> {
  await db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())");
  const applied = new Set((await db.query<{ name: string }>("SELECT name FROM schema_migrations")).map((r) => r.name));
  const files = fs.readdirSync(migrationsDir()).filter((f) => f.endsWith(".sql")).sort();
  const ran: string[] = [];
  for (const f of files) {
    if (applied.has(f)) continue;
    const sql = fs.readFileSync(path.join(migrationsDir(), f), "utf8");
    await db.exec(`BEGIN;\n${sql}\n;INSERT INTO schema_migrations (name) VALUES ('${f.replace(/'/g, "''")}');\nCOMMIT;`);
    ran.push(f);
  }
  return ran;
}

const g = globalThis as unknown as { __rampleDb?: Promise<Db> };

export function getDb(): Promise<Db> {
  if (!g.__rampleDb) {
    g.__rampleDb = (async () => {
      if (!process.env.DATABASE_URL && process.env.VERCEL) {
        throw new Error("DATABASE_URL is not set in Vercel. Add the Supabase Transaction pooler connection string (Project Settings > Environment Variables), then redeploy.");
      }
      const db = process.env.DATABASE_URL
        ? await createPg(process.env.DATABASE_URL)
        : await createPglite(process.env.PGLITE_DIR ?? path.join(process.cwd(), "data", "pglite"));
      await migrate(db);
      return db;
    })();
    g.__rampleDb.catch(() => {
      g.__rampleDb = undefined;
    });
  }
  return g.__rampleDb;
}

/** Test helper: drop the cached connection so the next getDb() opens a fresh one. */
export async function resetDbForTests(): Promise<void> {
  if (g.__rampleDb) {
    const db = await g.__rampleDb.catch(() => null);
    g.__rampleDb = undefined;
    await db?.close();
  }
}

export async function q<T = Row>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await getDb()).query<T>(sql, params);
}

export async function one<T = Row>(sql: string, params: unknown[] = []): Promise<T> {
  const rows = await q<T>(sql, params);
  if (rows.length === 0) throw new NotFoundError("Record not found");
  return rows[0];
}

export async function maybe<T = Row>(sql: string, params: unknown[] = []): Promise<T | null> {
  const rows = await q<T>(sql, params);
  return rows[0] ?? null;
}

export async function tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T> {
  return (await getDb()).tx(fn);
}

export const json = (v: unknown) => JSON.stringify(v ?? null);
export const newId = (prefix = "") => `${prefix}${randomUUID()}`;

export class NotFoundError extends Error {}
export class UserError extends Error {}

export function todayIso(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

export function monthKey(now = new Date()): string {
  return now.toISOString().slice(0, 7);
}
