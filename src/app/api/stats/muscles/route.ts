import { NextResponse } from "next/server";
import { z } from "zod";

import { summarizeRegions, type MuscleLoadRow } from "@/domain/muscles/body-regions";
import { requireApiUser } from "@/server/auth/middleware";
import { apiError, enforceRateLimit } from "@/server/http/request";
import { readMuscleLoad } from "@/server/stats/repository";
import { PUBLIC_READ_RATE_LIMIT } from "@/server/http/rate-limit";

/**
 * `GET /api/stats/muscles?days=14` — effective sets per body region.
 *
 * The query counts sets per exercise and names the muscles each one claims; the
 * anatomy — which muscle shades which region, and what a supporting role is
 * worth — is applied here from `@/domain/muscles/body-regions`, so the SQL
 * never encodes a body and the body map never encodes a query.
 */

export const dynamic = "force-dynamic";

/** A year is the widest window the map is meaningful over; the screen asks 14. */
const paramsSchema = z.object({ days: z.coerce.number().int().min(1).max(365) });

export async function GET(request: Request): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "stats-read", PUBLIC_READ_RATE_LIMIT);
  if (limited) return limited;

  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const url = new URL(request.url);
  const parsed = paramsSchema.safeParse({ days: url.searchParams.get("days") ?? 14 });
  if (!parsed.success) {
    return apiError("bad_request", "Invalid day count.");
  }

  const since = new Date(Date.now() - parsed.data.days * 24 * 60 * 60 * 1000);
  const rows: MuscleLoadRow[] = await readMuscleLoad(auth.user.id, since);

  return NextResponse.json({
    days: parsed.data.days,
    since: since.toISOString(),
    ...summarizeRegions(rows),
  });
}
