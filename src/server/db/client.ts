import "server-only";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

import { env } from "@/server/env";
import * as schema from "./schema";

/**
 * Drizzle client (ARCHITECTURE.md: DB code is server-only).
 *
 * The pool is cached on `globalThis` because Next's dev server re-evaluates
 * modules on every hot reload; without this each reload would leak a pool and
 * eventually exhaust Postgres connections.
 */

declare global {
  var __cyclefitPool: Pool | undefined;
}

function createPool(): Pool {
  return new Pool({
    connectionString: env.DATABASE_URL,
    // One container, one modest workload — this is well above what a
    // single-user gym app needs and well below Postgres' default limit.
    max: 10,
    idleTimeoutMillis: 30_000,
    // Fail fast rather than hanging a request when Postgres is down; the
    // caller turns this into a 503 instead of a stuck spinner.
    connectionTimeoutMillis: 5_000,
  });
}

export const pool: Pool =
  globalThis.__cyclefitPool ?? (globalThis.__cyclefitPool = createPool());

if (env.NODE_ENV !== "production") {
  globalThis.__cyclefitPool = pool;
}

export const db = drizzle(pool, { schema });

export type Database = typeof db;

/**
 * What a write needs from a database handle.
 *
 * Narrowed rather than typed as the full client because a Drizzle transaction
 * is a `PgTransaction`, not a `NodePgDatabase`: a helper typed as `Database`
 * could only accept one behind a cast, and that cast would let a future call to
 * `.transaction()` compile inside an already-open transaction.
 */
export type TransactionRunner = Pick<
  Database,
  "select" | "insert" | "update" | "delete"
>;

export { schema };
