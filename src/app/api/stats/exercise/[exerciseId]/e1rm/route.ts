import { NextResponse } from "next/server";
import { z } from "zod";

import { buildExerciseSeries } from "@/lib/stats/e1rm-series";
import { requireApiUser } from "@/server/auth/middleware";
import { apiError, enforceRateLimit } from "@/server/http/request";
import { readExerciseRecordHistory, readExerciseSets } from "@/server/stats/repository";
import { PUBLIC_READ_RATE_LIMIT } from "@/server/http/rate-limit";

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
 *
 * `records` is the stored estimate history for the same lift, and it travels
 * with the sets rather than behind a second request because the chart cannot be
 * drawn correctly without it: the curve is capped at the most recent sessions,
 * so which of its points were records is a question only the longer history can
 * answer.
 */

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ exerciseId: string }> };

const paramsSchema = z.object({ exerciseId: z.string().uuid() });

export async function GET(
  request: Request,
  context: RouteContext,
): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "stats-read", PUBLIC_READ_RATE_LIMIT);
  if (limited) return limited;

  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const parsed = paramsSchema.safeParse(await context.params);
  if (!parsed.success) {
    return apiError("bad_request", "Invalid exercise id.");
  }

  const [rows, records] = await Promise.all([
    readExerciseSets(auth.user.id, parsed.data.exerciseId),
    readExerciseRecordHistory(auth.user.id, parsed.data.exerciseId),
  ]);

  return NextResponse.json({
    exerciseId: parsed.data.exerciseId,
    ...buildExerciseSeries(rows, parsed.data.exerciseId),
    records,
  });
}
