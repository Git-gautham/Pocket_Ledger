import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import * as schema from "./schema";

export type DB = PgDatabase<PgQueryResultHKT, typeof schema>;

declare global {
  // eslint-disable-next-line no-var
  var __plDb: Promise<DB> | undefined;
}

/**
 * DATABASE_URL=postgres://… → node-postgres (Neon pooled URL in production).
 * DATABASE_URL=pglite:./.pglite → embedded Postgres for local dev and tests.
 */
export async function createDb(url: string): Promise<DB> {
  if (url.startsWith("pglite:")) {
    const { PGlite } = await import("@electric-sql/pglite");
    const { drizzle } = await import("drizzle-orm/pglite");
    const dir = url.slice("pglite:".length);
    const client = dir && dir !== "memory" ? new PGlite(dir) : new PGlite();
    return drizzle(client, { schema }) as unknown as DB;
  }
  const { Pool } = await import("pg");
  const { drizzle } = await import("drizzle-orm/node-postgres");
  // A page fires ~15 small queries at once. With only 3 connections they queued in waves; Neon's
  // pooled endpoint (PgBouncer) takes many more, and idle ones close before Neon suspends.
  const pool = new Pool({ connectionString: url, max: 12, idleTimeoutMillis: 60_000 });
  return drizzle(pool, { schema }) as unknown as DB;
}

export function getDb(): Promise<DB> {
  if (!globalThis.__plDb) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is not set");
    globalThis.__plDb = createDb(url);
  }
  return globalThis.__plDb;
}

export { schema };
