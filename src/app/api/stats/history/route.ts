import { NextResponse } from "next/server";

import { requireApiUser } from "@/server/auth/middleware";
import { apiError } from "@/server/http/request";
import { listSessionPage } from "@/server/repositories/session-history";

/**
 * `GET /api/stats/history?cursor=…` — the signed-in owner's workouts, newest
 * first, one page of them: `{ sessions, nextCursor }`.
 *
 * The first page is rendered with `/stats` itself; this route is the pages
 * after it, which is how the list reaches back past the first fifty. `cursor`
 * is the opaque `nextCursor` of the page before, and `nextCursor` is null on the
 * last page. One the server did not issue is a 400, never a driver error, and a
 * parameter given twice is refused rather than resolved by picking a copy: two
 * cursors are two different pages.
 *
 * The page size is the server's, not a parameter: a client-chosen limit would
 * be a way to ask for the whole history in one response.
 */

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<NextResponse> {
  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const params = new URL(request.url).searchParams;
  const cursors = params.getAll("cursor");
  const unknown = [...params.keys()].some((key) => key !== "cursor");
  if (cursors.length > 1 || unknown) {
    return apiError(
      "bad_request",
      "That is not a page of history this endpoint serves.",
    );
  }

  const [cursor] = cursors;
  const outcome = await listSessionPage(auth.user.id, { cursor });
  if (!outcome.ok) {
    return apiError("bad_request", "That page of history cannot be continued.");
  }

  return NextResponse.json(outcome.page, { headers: { "Cache-Control": "no-store" } });
}
