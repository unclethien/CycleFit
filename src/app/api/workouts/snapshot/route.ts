import { NextResponse } from "next/server";

import { requireApiUser } from "@/server/auth/middleware";
import { getWorkoutSnapshot } from "@/server/services/workout-snapshot";
import { QUEUE_OWNER_HEADER } from "@/lib/offline/queue-owner";
import { etagOf, matchesIfNoneMatch } from "@/server/http/etag";
import { apiError, enforceRateLimit } from "@/server/http/request";
import { SNAPSHOT_RATE_LIMIT } from "@/server/http/rate-limit";

/**
 * `GET /api/workouts/snapshot` — everything the app needs to work with no
 * network (docs/OFFLINE_SYNC.md §2).
 *
 * One request returning exactly the three keys §2 names, because the client
 * overwrites its snapshot wholesale: assembling it from separate endpoints
 * would let a torn state — a plan read before a substitution beside a session
 * read after it — become what an offline cold start renders.
 *
 * The service worker never caches `/api/*` (src/app/sw.ts), so this is the
 * write path into Dexie and not a cache the browser manages.
 *
 * The response carries an `ETag` and is `private, no-cache`: the browser stores
 * it but must ask before every reuse, sending `If-None-Match`, and a snapshot
 * that has not changed answers 304 with no body, which `fetch` hands the app as
 * the stored copy. Freshness is therefore exactly what it was (every refresh
 * still reaches the server and the server still builds the snapshot), and what
 * a refetch on focus no longer costs is the download. A body is never reused
 * without that check, and offline the request simply fails as it always has.
 * `Vary` names what the answer depends on, so one account's stored copy is
 * never offered to another's request.
 */

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "workout-snapshot", SNAPSHOT_RATE_LIMIT);
  if (limited) return limited;

  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  if (request.headers.get(QUEUE_OWNER_HEADER) !== auth.user.id) {
    return apiError("forbidden", "This offline cache belongs to a different account.");
  }

  const body = JSON.stringify(await getWorkoutSnapshot(auth.user.id));
  const etag = etagOf(body);
  const headers = {
    ETag: etag,
    "Cache-Control": "private, no-cache",
    Vary: `Cookie, ${QUEUE_OWNER_HEADER}`,
  };

  if (matchesIfNoneMatch(request.headers.get("if-none-match"), etag)) {
    return new NextResponse(null, { status: 304, headers });
  }

  return new NextResponse(body, {
    status: 200,
    headers: { ...headers, "Content-Type": "application/json" },
  });
}
