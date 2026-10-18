import { NextResponse } from "next/server";
import { z } from "zod";

import { gridStartDay } from "@/lib/stats/heatmap-grid";
import { requireApiUser } from "@/server/auth/middleware";
import { apiError, enforceRateLimit } from "@/server/http/request";
import { findProfileSnapshotSettings } from "@/server/repositories/profile";
import { readHeatmap } from "@/server/stats/repository";
import { localDate, resolveTimeZone } from "@/server/time/zone";
import { PUBLIC_READ_RATE_LIMIT } from "@/server/http/rate-limit";

/**
 * `GET /api/stats/heatmap?weeks=26` — training days for the activity grid.
 *
 * Days with no training are absent rather than zero-filled: the grid draws a
 * square per date and looks each one up, so the empty ones cost nothing to
 * leave out. The summary tiles above the grid are derived from this same
 * payload, so the numbers and the squares can never disagree — which only
 * holds if the window is the grid's own range, whole local days from the
 * Monday that opens its oldest column. Hence `gridStartDay`, shared with the
 * component that draws it, and the user's own zone rather than the server's.
 */

export const dynamic = "force-dynamic";

/** Two years is the widest grid worth drawing on a phone; the screen asks 26. */
const paramsSchema = z.object({ weeks: z.coerce.number().int().min(1).max(104) });

export async function GET(request: Request): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "stats-read", PUBLIC_READ_RATE_LIMIT);
  if (limited) return limited;

  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const url = new URL(request.url);
  const parsed = paramsSchema.safeParse({ weeks: url.searchParams.get("weeks") ?? 26 });
  if (!parsed.success) {
    return apiError("bad_request", "Invalid week count.");
  }

  const settings = await findProfileSnapshotSettings(auth.user.id);
  const timeZone = resolveTimeZone(settings?.timezone);
  const since = gridStartDay(localDate(new Date(), timeZone), parsed.data.weeks);
  const days = await readHeatmap(auth.user.id, since);

  return NextResponse.json({
    weeks: parsed.data.weeks,
    /** The first day the grid draws, `YYYY-MM-DD` in the user's zone. */
    since,
    days,
  });
}
