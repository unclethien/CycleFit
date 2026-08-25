import { NextResponse } from "next/server";

import { requireApiUser } from "@/server/auth/middleware";
import { getWorkoutSnapshot } from "@/server/services/workout-snapshot";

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

export async function GET(): Promise<NextResponse> {
  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  return NextResponse.json(await getWorkoutSnapshot(auth.user.id));
}
