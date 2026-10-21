import { NextResponse } from "next/server";

import { requireApiUser } from "@/server/auth/middleware";
import { enforceAiQuota } from "@/server/http/ai-quota";
import { MUTATION_RATE_LIMIT } from "@/server/http/rate-limit";
import { enforceRateLimit } from "@/server/http/request";
import { drainInspirations } from "@/server/services/inspirations";

/**
 * `POST /api/inspirations/drain` — analyse what is waiting.
 *
 * The work runs inside the request rather than behind a queue, which is the
 * documented trade for a single-user deployment with no worker to run: the
 * claim statement stops a second tab from taking the same entry, and the
 * per-call limit (one entry, the unit the quota charges) stops one request from
 * owning the whole inbox.
 *
 * It answers with the ids it processed, including none, so the screen can stop
 * polling without inspecting the entries again.
 */

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "inspiration-drain", MUTATION_RATE_LIMIT);
  if (limited) return limited;

  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const overQuota = enforceAiQuota(auth.user.id, "analysis");
  if (overQuota) return overQuota;

  // One analysis is one model call, so one call spends one unit of the quota
  // above; the screen asks again for whatever is still waiting.
  const { processed } = await drainInspirations(auth.user.id, { limit: 1 });

  return NextResponse.json({ processed });
}
