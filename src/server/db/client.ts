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

export function createPool(): Pool {
  const created = new Pool({
    connectionString: env.DATABASE_URL,
    // One container, one modest workload — this is well above what a
    // single-user gym app needs and well below Postgres' default limit.
    max: 10,
    idleTimeoutMillis: 30_000,
    // Fail fast rather than hanging a request when Postgres is down; the
    // caller turns this into a 503 instead of a stuck spinner.
    connectionTimeoutMillis: 5_000,
    // Sent as session settings on every connection the pool opens.
    statement_timeout: env.DB_STATEMENT_TIMEOUT_MS,
    idle_in_transaction_session_timeout: env.DB_IDLE_IN_TRANSACTION_TIMEOUT_MS,
  });
  // An idle client that loses its backend (Postgres restarted, the VM's network
  // blinked) makes the pool emit "error". With no listener that event is an
  // uncaught exception and takes the whole server down; with one, the pool has
  // already dropped the dead client and the next query opens a fresh one.
  created.on("error", (error: Error & { code?: string }) => {
    console.warn(
      `Postgres dropped an idle connection (${error.code ?? "no code"}); the pool will reconnect.`,
    );
  });
  return created;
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
