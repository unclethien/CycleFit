import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { OnboardingForm } from "@/features/onboarding/onboarding-form";
import { requirePageUser } from "@/server/auth/middleware";
import { findActiveCycle, findLatestDraftCycle } from "@/server/repositories/cycles";
import { findOnboardingState } from "@/server/repositories/profile";
import { listEquipment, listMovementPatterns } from "@/server/repositories/taxonomy";

export const metadata: Metadata = { title: "Set up" };
export const dynamic = "force-dynamic";

/**
 * `/onboarding` — Server Component shell around the RHF form.
 *
 * Unlike `/today` this is not part of the offline cold start: onboarding is a
 * network write and there is nothing useful to show for it in airplane mode,
 * so the guard and both catalogs run on the server and arrive with the page.
 *
 * When a lifter who already has a running or draft plan arrives from Settings
 * (`?from=settings`), the form opens in setup-editing mode rather than
 * replaying first-run onboarding.
 */
export default async function OnboardingPage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string | string[] }>;
}) {
  const user = await requirePageUser();
  const params = await searchParams;
  const fromSettings = Array.isArray(params.from)
    ? params.from.includes("settings")
    : params.from === "settings";

  const [state, equipment, movementPatterns, activeCycle, draftCycle] =
    await Promise.all([
      findOnboardingState(user.id),
      listEquipment(),
      listMovementPatterns(),
      fromSettings ? findActiveCycle(user.id) : Promise.resolve(undefined),
      fromSettings ? findLatestDraftCycle(user.id) : Promise.resolve(undefined),
    ]);

  if (!state) notFound();

  const hasPlan = Boolean(activeCycle || draftCycle);
  const mode = fromSettings && hasPlan ? "settings" : "first-run";

  return (
    <OnboardingForm
      state={state}
      catalogs={{ equipment, movementPatterns }}
      mode={mode}
    />
  );
}
