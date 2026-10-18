import { NextResponse } from "next/server";
import { z } from "zod";

import {
  isVolumeWindow,
  weekStartsEndingOn,
  VOLUME_WINDOWS,
} from "@/domain/stats/weekly-volume";
import { requireApiUser } from "@/server/auth/middleware";
import { apiError, enforceRateLimit } from "@/server/http/request";
import { findProfileSnapshotSettings } from "@/server/repositories/profile";
import { readWeeklyVolume } from "@/server/stats/repository";
import { localDate, resolveTimeZone } from "@/server/time/zone";
import { PUBLIC_READ_RATE_LIMIT } from "@/server/http/rate-limit";

/**
 * `GET /api/stats/volume?weeks=8` — training volume per ISO week per region.
 *
 * The week starts come back with the rows rather than being derived in the
 * browser, and that is the point: the buckets are the user's own weeks, resolved
 * in the zone their profile names, so the column a session lands in cannot move
 * because the reader is travelling. The chart draws one column per entry in
 * `weekStarts` and looks each one up — a week with no training is a column with
 * no bar, which is a reading, so absent rows are not zero-filled.
 */

export const dynamic = "force-dynamic";

/**
 * Three windows, and only three. A trend needs enough weeks to be a trend and
 * few enough bars to be legible on a phone; anything else would be a chart
 * nobody designed.
 */
const paramsSchema = z.object({
  weeks: z.coerce
    .number()
    .int()
    .refine(isVolumeWindow, {
      message: `weeks must be one of ${VOLUME_WINDOWS.join(", ")}`,
    }),
});

export async function GET(request: Request): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "stats-read", PUBLIC_READ_RATE_LIMIT);
  if (limited) return limited;

  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const url = new URL(request.url);
  const parsed = paramsSchema.safeParse({ weeks: url.searchParams.get("weeks") ?? 8 });
  if (!parsed.success) {
    return apiError("bad_request", "Invalid week count.");
  }

  const settings = await findProfileSnapshotSettings(auth.user.id);
  const timeZone = resolveTimeZone(settings?.timezone);
  const weekStarts = weekStartsEndingOn(
    localDate(new Date(), timeZone),
    parsed.data.weeks,
  );
  const since = weekStarts[0]!;
  const rows = await readWeeklyVolume(auth.user.id, since);

  return NextResponse.json({
    weeks: parsed.data.weeks,
    /** The Monday the window opens on, `YYYY-MM-DD` in the user's zone. */
    since,
    weekStarts,
    rows,
  });
}
