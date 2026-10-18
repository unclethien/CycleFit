import { NextResponse } from "next/server";

import { requireApiUser } from "@/server/auth/middleware";
import { readLoggedExercises } from "@/server/stats/repository";
import { enforceRateLimit } from "@/server/http/request";
import { PUBLIC_READ_RATE_LIMIT } from "@/server/http/rate-limit";

/**
 * `GET /api/stats/exercises` — the exercises this user has actually trained.
 *
 * The progress chart's picker reads from here rather than from the library
 * search: a curve for an exercise that was never performed is an empty chart,
 * and asking someone to find the four exercises with a line among three
 * thousand rows is not a picker.
 */

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "stats-read", PUBLIC_READ_RATE_LIMIT);
  if (limited) return limited;

  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  return NextResponse.json({ exercises: await readLoggedExercises(auth.user.id) });
}
