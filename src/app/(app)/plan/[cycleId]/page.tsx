import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { CoachEntry } from "@/features/coach/coach-entry";
import { CycleEditor } from "@/features/cycles/cycle-editor";
import { ResetPlanControl } from "@/features/cycles/reset-plan-control";
import { SyncEngineProvider } from "@/features/offline/sync-engine-provider";
import { withCoachDefaults } from "@/lib/coach/preferences";
import { requirePageUser } from "@/server/auth/middleware";
import { env } from "@/server/env";
import { findEditableCycle } from "@/server/repositories/cycle-editor";
import { findOnboardingStatus } from "@/server/repositories/profile";

export const metadata: Metadata = { title: "Cycle" };
export const dynamic = "force-dynamic";

export default async function CyclePage({
  params,
}: {
  params: Promise<{ cycleId: string }>;
}) {
  const user = await requirePageUser();
  const { cycleId } = await params;

  const [cycle, status] = await Promise.all([
    findEditableCycle(user.id, cycleId),
    findOnboardingStatus(user.id),
  ]);
  // Someone else's cycle is not found rather than forbidden, matching the
  // Route Handler: answering differently would confirm the id exists.
  if (!cycle) notFound();

  // Whether a second opinion is available is a server fact; the banner only
  // offers Regenerate when there is a model behind it to ask.
  return (
    <CycleEditor
      cycle={cycle}
      aiEnabled={env.ENABLE_AI}
      coachEntry={
        env.ENABLE_AI ? (
          <CoachEntry
            coachName={withCoachDefaults({ coachName: status?.coachName }).coachName}
            subtitle="Questions about this plan"
            testId="cycle-coach-entry"
          />
        ) : null
      }
      resetControl={
        // Reset needs the device's queue drained first, and the queue lives
        // behind the sync provider the editor otherwise has no use for.
        cycle.status === "active" ? (
          <SyncEngineProvider userId={user.id}>
            <ResetPlanControl
              cycleId={cycle.id}
              revision={cycle.revision}
              aiEnabled={env.ENABLE_AI}
            />
          </SyncEngineProvider>
        ) : null
      }
    />
  );
}
