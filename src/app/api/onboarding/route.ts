import { NextResponse } from "next/server";

import { onboardingSchema } from "@/lib/onboarding/profile";
import { requireApiUser } from "@/server/auth/middleware";
import { MUTATION_RATE_LIMIT } from "@/server/http/rate-limit";
import { apiError, enforceRateLimit, parseJsonBody } from "@/server/http/request";
import {
  findOnboardingState,
  saveOnboarding,
  UnknownSlugError,
  InvalidScheduleError,
} from "@/server/repositories/profile";
import { listEquipment, listMovementPatterns } from "@/server/repositories/taxonomy";

/**
 * The onboarding form's read and write.
 *
 * `GET` returns the catalogs the form renders from alongside whatever the user
 * answered last time, so re-opening onboarding edits the existing answers rather
 * than presenting a blank form that would wipe them on submit.
 *
 * `PUT`, not `POST`: onboarding is idempotent by construction — the same body
 * submitted twice leaves the same rows, because equipment is replaced as a set
 * and restrictions are deactivated before the new ones are written.
 */

export const dynamic = "force-dynamic";

export async function GET(): Promise<NextResponse> {
  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const [state, equipment, movementPatterns] = await Promise.all([
    findOnboardingState(auth.user.id),
    listEquipment(),
    listMovementPatterns(),
  ]);

  // The row is created at registration, so its absence means the user was
  // deleted between the auth check and this read rather than that onboarding
  // has not happened — "not onboarded" is a null `onboardedAt`, not a null row.
  if (!state) return apiError("not_found", "That profile no longer exists.");

  return NextResponse.json({ state, equipment, movementPatterns });
}

export async function PUT(request: Request): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "onboarding-save", MUTATION_RATE_LIMIT);
  if (limited) return limited;

  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(request, onboardingSchema);
  if (!body.ok) return body.response;

  try {
    const { onboardedAt } = await saveOnboarding(auth.user.id, body.data);
    return NextResponse.json({ onboardedAt: onboardedAt.toISOString() });
  } catch (error) {
    if (error instanceof InvalidScheduleError) {
      return apiError("bad_request", error.message);
    }
    // A slug the catalog does not answer to is the caller's mistake, not a
    // fault: the whole submission is refused rather than silently recording a
    // narrower equipment set than the user selected.
    if (error instanceof UnknownSlugError) {
      return apiError("bad_request", error.message, { details: error.slugs });
    }
    throw error;
  }
}
