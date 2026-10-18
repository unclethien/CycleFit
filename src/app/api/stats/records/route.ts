import { NextResponse } from "next/server";
import { z } from "zod";

import { requireApiUser } from "@/server/auth/middleware";
import { apiError, enforceRateLimit } from "@/server/http/request";
import { readRecordTimeline } from "@/server/stats/repository";
import { PUBLIC_READ_RATE_LIMIT } from "@/server/http/rate-limit";

/**
 * `GET /api/stats/records?limit=50` — the records this user currently holds.
 *
 * Read straight from `personal_records`, newest first. Nothing here decides
 * what beats what: the write path settled that when the set was logged
 * (`@/domain/records/prs`), and a screen that re-derived records would be a
 * second opinion about the same history.
 *
 * Values come back in the unit their column stores, with `unit` naming it, for
 * the reason `/api/stats/exercise/[id]/e1rm` returns kilograms: the reader's
 * unit is a display preference and this endpoint has no opinion about it.
 */

export const dynamic = "force-dynamic";

/**
 * A user holds at most six records per exercise trained, so a couple of hundred
 * is already the whole history of a long-standing lifter; the timeline shows
 * the newest and the tile counts what it was given.
 */
const paramsSchema = z.object({ limit: z.coerce.number().int().min(1).max(200) });

export async function GET(request: Request): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "stats-read", PUBLIC_READ_RATE_LIMIT);
  if (limited) return limited;

  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const url = new URL(request.url);
  const parsed = paramsSchema.safeParse({ limit: url.searchParams.get("limit") ?? 50 });
  if (!parsed.success) {
    return apiError("bad_request", "Invalid record limit.");
  }

  const records = await readRecordTimeline(auth.user.id, { limit: parsed.data.limit });

  return NextResponse.json({ limit: parsed.data.limit, records });
}
