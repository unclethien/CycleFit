import { NextResponse } from "next/server";
import { sql } from "drizzle-orm";

import { db } from "@/server/db/client";
import {
  createMigrationCheck,
  readMigrationJournal,
} from "@/server/db/migration-readiness";
import { enforceRateLimit } from "@/server/http/request";
import { PUBLIC_READ_RATE_LIMIT } from "@/server/http/rate-limit";

/**
 * Container healthcheck (TRUENAS_DEPLOYMENT.md, docker-compose healthcheck).
 *
 * Unauthenticated by design — Docker probes it before any session exists — so
 * it returns a fixed shape and never any instance detail. The database ping is
 * what makes it meaningful: a `web` process that cannot reach Postgres is not
 * healthy, even though it is serving. So is one whose database lacks a migration
 * this image ships: see `migration-readiness.ts`, which also decides why an
 * older image on a newer database stays healthy.
 *
 * Both failures answer the same 503 and the same body, so the response says
 * nothing about which one it was.
 */
export const dynamic = "force-dynamic";

const migrationsCurrent = createMigrationCheck({
  readJournal: readMigrationJournal,
  countApplied: async () => {
    const result = await db.execute<{ applied: number }>(
      sql`select count(*)::int as applied from drizzle.__drizzle_migrations`,
    );
    return Number(result.rows[0]?.applied ?? 0);
  },
});

export async function GET(request: Request): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "health", PUBLIC_READ_RATE_LIMIT);
  if (limited) return limited;

  try {
    await db.execute(sql`select 1`);
    if (!(await migrationsCurrent())) throw new Error("migrations pending");
    return NextResponse.json({ status: "ok" });
  } catch {
    // No error text: this endpoint is reachable from the public origin.
    return NextResponse.json({ status: "degraded" }, { status: 503 });
  }
}
