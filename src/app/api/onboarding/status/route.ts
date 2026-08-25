import { NextResponse } from "next/server";

import { requireApiUser } from "@/server/auth/middleware";
import { findOnboardingStatus } from "@/server/repositories/profile";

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

export async function GET(): Promise<NextResponse> {
  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const status = await findOnboardingStatus(auth.user.id);

  return NextResponse.json({
    onboarded: status?.onboardedAt != null,
    onboardedAt: status?.onboardedAt?.toISOString() ?? null,
    // Carried here so /today needs one round-trip rather than two before it can
    // label a weight field.
    unitSystem: status?.unitSystem ?? "imperial",
  });
}
