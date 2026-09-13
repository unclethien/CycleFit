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
 * Server-rendered for three facts the client cannot honestly guess: who this
 * request is actually from, the name the user gave the coach, and whether this
 * deployment has a model behind it at all. They go to the conversation the
 * `(app)` layout already holds, which is also where the queue a proposal's
 * approval waits on was opened.
 */
export default async function CoachPage() {
  const user = await requirePageUser();
  const status = await findOnboardingStatus(user.id);

  return (
    <CoachScreen
      userId={user.id}
      coachName={withCoachDefaults({ coachName: status?.coachName }).coachName}
      aiEnabled={env.ENABLE_AI}
    />
  );
}
