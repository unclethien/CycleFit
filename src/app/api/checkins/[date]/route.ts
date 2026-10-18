import { NextResponse } from "next/server";

import { checkinDateSchema } from "@/lib/checkins/contract";
import { requireApiUser } from "@/server/auth/middleware";
import { apiError, enforceRateLimit } from "@/server/http/request";
import { readCheckinForDate } from "@/server/repositories/checkins";
import { PUBLIC_READ_RATE_LIMIT } from "@/server/http/rate-limit";

/**
 * `GET /api/checkins/YYYY-MM-DD` — what the signed-in user has stored for one
 * day: the check-in's answers and the day's weigh-in (docs/OFFLINE_SYNC.md §2).
 *
 * The editor needs this to tell "answered as empty" from "never loaded". It is
 * a read of the server's rows and nothing more — work still in the device's
 * queue is the client's to lay on top, which is why nothing here knows about
 * operations.
 *
 * Authenticated first, like every private route, so an anonymous or
 * wrong-account caller learns nothing — not even whether its date was
 * well-formed. The date is then validated before the rows are touched.
 *
 * `private, no-store` on every answer, refusals included: this is one person's
 * recovery log, it is stale the moment a queued check-in drains, and a shared
 * cache or the browser's own HTTP cache handing it back later would be both a
 * leak and a lie. The client keeps it in memory only.
 */

export const dynamic = "force-dynamic";

const NO_STORE = "private, no-store";

type Context = { params: Promise<{ date: string }> };

function uncached(response: NextResponse): NextResponse {
  response.headers.set("Cache-Control", NO_STORE);
  return response;
}

export async function GET(request: Request, context: Context): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "checkin-read", PUBLIC_READ_RATE_LIMIT);
  if (limited) return limited;

  const auth = await requireApiUser();
  if (!auth.ok) return uncached(auth.response);

  const { date } = await context.params;
  const parsed = checkinDateSchema.safeParse(date);
  if (!parsed.success) {
    return uncached(apiError("bad_request", "Ask for a calendar date as YYYY-MM-DD."));
  }

  const read = await readCheckinForDate(auth.user.id, parsed.data);

  return NextResponse.json(read, { headers: { "Cache-Control": NO_STORE } });
}
