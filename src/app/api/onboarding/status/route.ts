import { NextResponse } from "next/server";

import { withCoachDefaults } from "@/lib/coach/preferences";
import { requireApiUser } from "@/server/auth/middleware";
import { env } from "@/server/env";
import { findOnboardingStatus } from "@/server/repositories/profile";
import { enforceRateLimit } from "@/server/http/request";
import { PUBLIC_READ_RATE_LIMIT } from "@/server/http/rate-limit";

/**
 * Has this user finished onboarding?
 *
 * `/today` is a client route with a precached, `force-static` shell (PWA.md §2)
 * because the cold-start-in-airplane-mode journey is the phase's defining
 * requirement. A Server Component redirect is therefore not available to it,
 * and this is what it asks instead. Deliberately tiny: the answer is consulted
 * on every open, and the full onboarding read carries both catalogs.
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<NextResponse> {
  const limited = enforceRateLimit(
    request,
    "onboarding-status",
    PUBLIC_READ_RATE_LIMIT,
  );
  if (limited) return limited;

  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const status = await findOnboardingStatus(auth.user.id);

  return NextResponse.json({
    onboarded: status?.onboardedAt != null,
    onboardedAt: status?.onboardedAt?.toISOString() ?? null,
    // Carried here so /today needs one round-trip rather than two before it can
    // label a weight field.
    unitSystem: status?.unitSystem ?? "imperial",
    // And so it can offer the coach by the name the user chose, only where
    // there is a model behind it. Same reasoning as the unit: `/today` already
    // asks this question on every open, and a second request for a label is a
    // second request the cold start does not need.
    coachName: withCoachDefaults({ coachName: status?.coachName }).coachName,
    aiEnabled: env.ENABLE_AI,
  });
}
