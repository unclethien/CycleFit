import { NextResponse } from "next/server";

import { requireApiUser } from "@/server/auth/middleware";
import { getWorkoutSnapshot } from "@/server/services/workout-snapshot";
import { QUEUE_OWNER_HEADER } from "@/lib/offline/queue-owner";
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

  return NextResponse.json(await getWorkoutSnapshot(auth.user.id));
}
