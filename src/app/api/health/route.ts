import { NextResponse } from "next/server";
import { sql } from "drizzle-orm";

import { db } from "@/server/db/client";
import { enforceRateLimit } from "@/server/http/request";
import { PUBLIC_READ_RATE_LIMIT } from "@/server/http/rate-limit";

/**
 * Container healthcheck (TRUENAS_DEPLOYMENT.md, docker-compose healthcheck).
 *
 * Unauthenticated by design — Docker probes it before any session exists — so
 * it returns a fixed shape and never any instance detail. The database ping is
 * what makes it meaningful: a `web` process that cannot reach Postgres is not
 * healthy, even though it is serving.
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "health", PUBLIC_READ_RATE_LIMIT);
  if (limited) return limited;

  try {
    await db.execute(sql`select 1`);
    return NextResponse.json({ status: "ok" });
  } catch {
    // No error text: this endpoint is reachable from the public origin.
    return NextResponse.json({ status: "degraded" }, { status: 503 });
  }
}
