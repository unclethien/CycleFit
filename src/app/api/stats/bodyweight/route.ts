import { NextResponse } from "next/server";

import { requireApiUser } from "@/server/auth/middleware";
import { readBodyweightSeries } from "@/server/stats/repository";
import { enforceRateLimit } from "@/server/http/request";
import { PUBLIC_READ_RATE_LIMIT } from "@/server/http/rate-limit";

/**
 * `GET /api/stats/bodyweight` — every weigh-in this user has, oldest first.
 *
 * No parameters, and no zod schema for them, because the card has no range
 * control: a weight history is one row per measured day, so the whole series is
 * small enough to send and a window would be a control nobody asked for. The
 * cap exists only so a decade of daily weigh-ins cannot become an unbounded
 * response; it keeps the recent end, which is the end being read.
 *
 * `latest` is carried beside the entries rather than left to `entries.at(-1)`,
 * so the readout does not silently depend on the order of the array.
 */

export const dynamic = "force-dynamic";

/** The most readings one response carries, newest kept. */
export const MAX_BODYWEIGHT_POINTS = 365;

export async function GET(request: Request): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "stats-read", PUBLIC_READ_RATE_LIMIT);
  if (limited) return limited;

  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const entries = await readBodyweightSeries(auth.user.id, MAX_BODYWEIGHT_POINTS);

  return NextResponse.json({
    entries,
    latest: entries.at(-1) ?? null,
  });
}
