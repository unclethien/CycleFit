import { NextResponse } from "next/server";

import { requireApiUser } from "@/server/auth/middleware";
import { PUBLIC_READ_RATE_LIMIT } from "@/server/http/rate-limit";
import { apiError, enforceRateLimit } from "@/server/http/request";
import { listOlderCycles } from "@/server/repositories/cycle-editor";

/**
 * `GET /api/cycles/older?cursor=…` — a page of the signed-in owner's finished
 * cycles from before the plan list's recent window, newest first:
 * `{ cycles, nextCursor }`.
 *
 * `cursor` is required and opaque: the plan page hands the first one down, and
 * each page returns the next, null on the last. One the server did not issue is
 * a 400, never a driver error, and a parameter given twice is refused rather
 * than resolved by picking a copy. The page size is the server's, so a client
 * cannot ask for every cycle in one response.
 */

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "cycles-older", PUBLIC_READ_RATE_LIMIT);
  if (limited) return limited;

  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const params = new URL(request.url).searchParams;
  const cursors = params.getAll("cursor");
  const unknown = [...params.keys()].some((key) => key !== "cursor");
  const [cursor] = cursors;
  if (cursors.length !== 1 || unknown || cursor === undefined) {
    return apiError("bad_request", "That is not a page of plans this endpoint serves.");
  }

  const outcome = await listOlderCycles(auth.user.id, cursor);
  if (!outcome.ok) {
    return apiError("bad_request", "Those plans cannot be continued from there.");
  }

  return NextResponse.json(
    { cycles: outcome.cycles, nextCursor: outcome.nextCursor },
    { headers: { "Cache-Control": "no-store" } },
  );
}
