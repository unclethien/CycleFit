import { NextResponse } from "next/server";
import { z } from "zod";

import { requireApiUser } from "@/server/auth/middleware";
import { apiError } from "@/server/http/request";
import { readHeatmap } from "@/server/stats/repository";

/**
 * `GET /api/stats/heatmap?weeks=26` — training days for the activity grid.
 *
 * Days with no training are absent rather than zero-filled: the grid draws a
 * square per date and looks each one up, so the empty ones cost nothing to
 * leave out. The summary tiles above the grid are derived from this same
 * payload, so the numbers and the squares can never disagree.
 */

export const dynamic = "force-dynamic";

/** Two years is the widest grid worth drawing on a phone; the screen asks 26. */
const paramsSchema = z.object({ weeks: z.coerce.number().int().min(1).max(104) });

export async function GET(request: Request): Promise<NextResponse> {
  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const url = new URL(request.url);
  const parsed = paramsSchema.safeParse({ weeks: url.searchParams.get("weeks") ?? 26 });
  if (!parsed.success) {
    return apiError("bad_request", "Invalid week count.");
  }

  const since = new Date(Date.now() - parsed.data.weeks * 7 * 24 * 60 * 60 * 1000);
  const days = await readHeatmap(auth.user.id, since);

  return NextResponse.json({
    weeks: parsed.data.weeks,
    since: since.toISOString(),
    days,
  });
}
