import type { Metadata } from "next";

import { CoachScreen } from "@/features/coach/coach-screen";
import { withCoachDefaults } from "@/lib/coach/preferences";
import { requirePageUser } from "@/server/auth/middleware";
import { env } from "@/server/env";
import { findOnboardingStatus } from "@/server/repositories/profile";

export const metadata: Metadata = { title: "Coach" };
export const dynamic = "force-dynamic";

/**
 * `/coach`.
 *
 * Server-rendered for two facts the client cannot honestly guess: the name the
 * user gave the coach, and whether this deployment has a model behind it at
 * all. Approving a proposal is a plan change, and a plan change waits for this
 * device's queue to drain — the queue the `(app)` layout has already opened.
 */
export default async function CoachPage() {
  const user = await requirePageUser();
  const status = await findOnboardingStatus(user.id);

  return (
    <CoachScreen
      coachName={withCoachDefaults({ coachName: status?.coachName }).coachName}
      aiEnabled={env.ENABLE_AI}
    />
  );
}
