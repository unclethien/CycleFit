import { NextResponse } from "next/server";
import { z } from "zod";

import { buildExerciseSeries } from "@/lib/stats/e1rm-series";
import { requireApiUser } from "@/server/auth/middleware";
import { apiError } from "@/server/http/request";
import { readExerciseSets } from "@/server/stats/repository";

/**
 * `GET /api/stats/exercise/:exerciseId/e1rm` — one exercise's progress curve.
 *
 * The estimate is Phase 4's: `buildExerciseSeries` runs the logged sets through
 * `toLoggedEntry` and `bestEstimateOf`, so the number the chart draws is the
 * number the progression engine reasons with. Loads come back in kilograms, the
 * unit the database stores; the reader's unit is a display preference the chart
 * already has and this endpoint has no opinion about.
 *
 * An exercise logged without weights still has a curve — best hold, or best rep
 * count — because "no estimate" and "no progress worth plotting" are not the
 * same thing.
 */

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ exerciseId: string }> };

const paramsSchema = z.object({ exerciseId: z.string().uuid() });

export async function GET(
  _request: Request,
  context: RouteContext,
): Promise<NextResponse> {
  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const parsed = paramsSchema.safeParse(await context.params);
  if (!parsed.success) {
    return apiError("bad_request", "Invalid exercise id.");
  }

  const rows = await readExerciseSets(auth.user.id, parsed.data.exerciseId);

  return NextResponse.json({
    exerciseId: parsed.data.exerciseId,
    ...buildExerciseSeries(rows, parsed.data.exerciseId),
  });
}
