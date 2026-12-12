import { NextResponse } from "next/server";
import { z } from "zod";

import { requireApiUser } from "@/server/auth/middleware";
import { apiError, enforceRateLimit } from "@/server/http/request";
import { gridWindowStart, MAX_GRID_WEEKS } from "@/server/stats/grid-window";
import {
  countRecordsSince,
  readBestPerLift,
  readRecordTimeline,
} from "@/server/stats/repository";
import { PUBLIC_READ_RATE_LIMIT } from "@/server/http/rate-limit";

/**
 * `GET /api/stats/records?limit=50&weeks=26` — the records this user currently
 * holds.
 *
 * Read straight from `personal_records`, newest first. Nothing here decides
 * what beats what: the write path settled that when the set was logged
 * (`@/domain/records/prs`), and a screen that re-derived records would be a
 * second opinion about the same history.
 *
 * Values come back in the unit their column stores, with `unit` naming it, for
 * the reason `/api/stats/exercise/[id]/e1rm` returns kilograms: the reader's
 * unit is a display preference and this endpoint has no opinion about it.
 *
 * Three readings of one table, because the Overview and the Exercises tab share
 * this one request. `records` is the newest `limit` of them, for the timeline.
 * Nothing that needs every record is derived from that capped list: `inWindow`
 * is counted in SQL over the activity grid's own window (`weeks`, resolved to
 * `since` exactly as `/api/stats/heatmap` resolves it), and `bests` is each
 * lift's standing best in the preferred category order, however old.
 */

export const dynamic = "force-dynamic";

/**
 * The timeline's length. A couple of hundred rows is already more than a phone
 * screen is read for; the counts and the bests do not depend on it.
 */
const paramsSchema = z.object({
  limit: z.coerce.number().int().min(1).max(200),
  weeks: z.coerce.number().int().min(1).max(MAX_GRID_WEEKS),
});

export async function GET(request: Request): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "stats-read", PUBLIC_READ_RATE_LIMIT);
  if (limited) return limited;

  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const url = new URL(request.url);
  const parsed = paramsSchema.safeParse({
    limit: url.searchParams.get("limit") ?? 50,
    weeks: url.searchParams.get("weeks") ?? 26,
  });
  if (!parsed.success) {
    return apiError("bad_request", "Invalid record limit or week count.");
  }

  const { limit, weeks } = parsed.data;
  const since = await gridWindowStart(auth.user.id, weeks);
  const [records, inWindow, bests] = await Promise.all([
    readRecordTimeline(auth.user.id, { limit }),
    countRecordsSince(auth.user.id, since),
    readBestPerLift(auth.user.id),
  ]);

  return NextResponse.json({ limit, weeks, since, inWindow, bests, records });
}
