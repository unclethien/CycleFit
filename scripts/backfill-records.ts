/**
 * Write personal records and estimated one-rep maxes for workouts already
 * logged.
 *
 *   pnpm db:backfill-records
 *
 * Records are written when a workout finishes; sessions completed before that
 * existed have none. This walks them oldest first and calls the same service
 * the finish path calls, so the rows it produces are the rows a live finish
 * would have produced — order matters, because a record is the current best and
 * replaying history out of order would leave the wrong set holding the title.
 *
 * Safe to re-run: an estimate is keyed by its set, and a record is replaced only
 * by a candidate that beats it, so a second run over the same sessions writes
 * nothing.
 *
 * Per docs/DECISIONS/0004 this runs on Node's native type stripping, so it
 * stays type-annotation-only and reads its own environment rather than
 * importing src/server/env.ts, the same as scripts/db-migrate.ts.
 */
import { asc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

import * as schema from "../src/server/db/schema/index.ts";
import { refreshSessionRecords } from "../src/server/services/records.ts";

const databaseUrl = process.env.DATABASE_URL?.trim();

if (!databaseUrl) {
  console.error("DATABASE_URL is required to backfill records.");
  process.exit(1);
}

const pool = new Pool({ connectionString: databaseUrl, max: 1 });

try {
  const db = drizzle(pool, { schema });

  const sessions = await db
    .select({
      id: schema.workoutSessions.id,
      userId: schema.workoutSessions.userId,
    })
    .from(schema.workoutSessions)
    .where(eq(schema.workoutSessions.status, "completed"))
    // Oldest first. `completed_at` is nullable in shape, so `started_at` and
    // then the id keep the walk total and repeatable.
    .orderBy(
      asc(schema.workoutSessions.completedAt),
      asc(schema.workoutSessions.startedAt),
      asc(schema.workoutSessions.id),
    );

  let e1rmsInserted = 0;
  let recordsUpserted = 0;

  for (const session of sessions) {
    // One transaction per session, matching the finish path: a run interrupted
    // halfway leaves whole sessions applied and the rest to a re-run.
    const counts = await db.transaction((tx) =>
      refreshSessionRecords(tx, session.userId, session.id),
    );

    e1rmsInserted += counts.e1rmsInserted;
    recordsUpserted += counts.recordsUpserted;
  }

  console.log(`Completed sessions:  ${String(sessions.length)}`);
  console.log(`Estimates written:   ${String(e1rmsInserted)}`);
  console.log(`Records replaced:    ${String(recordsUpserted)}`);
} catch (error) {
  console.error("Backfill failed:", error);
  process.exitCode = 1;
} finally {
  await pool.end();
}
