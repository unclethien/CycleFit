import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { OnboardingForm } from "@/features/onboarding/onboarding-form";
import { requirePageUser } from "@/server/auth/middleware";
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
 */
export default async function OnboardingPage() {
  const user = await requirePageUser();

  const [state, equipment, movementPatterns] = await Promise.all([
    findOnboardingState(user.id),
    listEquipment(),
    listMovementPatterns(),
  ]);

  if (!state) notFound();

  return <OnboardingForm state={state} catalogs={{ equipment, movementPatterns }} />;
}
