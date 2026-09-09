import { NextResponse } from "next/server";

import { requireApiUser } from "@/server/auth/middleware";
import { MUTATION_RATE_LIMIT } from "@/server/http/rate-limit";
import { enforceRateLimit } from "@/server/http/request";
import { pushUnavailable } from "@/server/push/availability";
import { notifyTodayTriggers } from "@/server/push/today-triggers";

/**
 * Today asking whether anything is due (docs/PWA.md "Web Push").
 *
 * `/today` is a `force-static` route whose data all arrives client-side, so
 * there is no server render to hang a cycle-ending or reminder check off. This
 * is that check: the screen calls it on open when this browser has notifications
 * on, and the answer is always the same — the work happens after the response.
 *
 * The client cannot be trusted to have decided anything. Consent, the clock
 * and the deduplication are all re-read here, so a browser that posts on every
 * open still produces at most one notification per event.
 */

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<NextResponse> {
  const disabled = pushUnavailable();
  if (disabled) return disabled;

  const limited = enforceRateLimit(request, "push-today", MUTATION_RATE_LIMIT);
  if (limited) return limited;

  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  await notifyTodayTriggers(auth.user.id);

  // Deliberately says nothing about what was queued: the screen has no use for
  // it, and reporting it would invite a client that decides for itself.
  return NextResponse.json({ checked: true });
}
