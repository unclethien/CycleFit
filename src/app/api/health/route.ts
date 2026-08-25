import { NextResponse } from "next/server";
import { sql } from "drizzle-orm";

import { db } from "@/server/db/client";

/**
 * Container healthcheck (TRUENAS_DEPLOYMENT.md, docker-compose healthcheck).
 *
 * Unauthenticated by design — Docker probes it before any session exists — so
 * it returns a fixed shape and never any instance detail. The database ping is
 * what makes it meaningful: a `web` process that cannot reach Postgres is not
 * healthy, even though it is serving.
 */
export const dynamic = "force-dynamic";

export async function GET(): Promise<NextResponse> {
  try {
    await db.execute(sql`select 1`);
    return NextResponse.json({ status: "ok" });
  } catch {
    // No error text: this endpoint is reachable from the public origin.
    return NextResponse.json({ status: "degraded" }, { status: 503 });
  }
}
