import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { CoachEntry } from "@/features/coach/coach-entry";
import { CycleEditor } from "@/features/cycles/cycle-editor";
import { PlanChangeMenu } from "@/features/cycles/plan-change-menu";
import { PlanExitControls } from "@/features/cycles/plan-exit-controls";
import { DraftRestrictionsNote } from "@/features/onboarding/draft-restrictions-note";
import { withCoachDefaults } from "@/lib/coach/preferences";
import { requirePageUser } from "@/server/auth/middleware";
import { env } from "@/server/env";
import { findEditableCycle } from "@/server/repositories/cycle-editor";
import { findActiveCycle } from "@/server/repositories/cycles";
import { findOnboardingStatus } from "@/server/repositories/profile";
import { readCatchUpOffer, readSwapDayOptions } from "@/server/services/plan-controls";
import { readRewriteOffer } from "@/server/services/plan-rewrite";
import { hasLoggedWorkouts } from "@/server/services/plan-ending";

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

  /*
   * Which dates a swap could name, read from the same server predicate the
   * preview and the approval use.
   *
   * The editor's own day list cannot answer this: it has no sessions on it, so
   * it cannot say which workouts have been started, and no timezone, so it
   * cannot say which dates have passed. Read only for an active plan, which is
   * the only kind that can be swapped at all.
   */
  const swap =
    cycle.status === "active"
      ? await readSwapDayOptions(user.id, cycle.id, cycle.revision)
      : null;

  // Skipped workouts that could be brought to today, from the predicate the
  // preview and the approval use, so the menu never offers one they refuse.
  const catchUp =
    cycle.status === "active"
      ? await readCatchUpOffer(user.id, cycle.id, cycle.revision)
      : null;

  // Whether any day ahead is left for a rewrite to replace, from the predicate
  // the preview and the approval use, so the page never offers one they refuse.
  const rewrite =
    cycle.status === "active"
      ? await readRewriteOffer(user.id, cycle.id, cycle.revision)
      : null;

  // Delete is offered only for a plan nobody trained on; the server asks again
  // when the tap arrives, in case a workout started elsewhere since.
  const exitable = cycle.status === "active" || cycle.status === "archived";
  const canDelete = exitable && !(await hasLoggedWorkouts(user.id, cycle.id));

  // A draft cannot start while another plan runs; the editor names that plan
  // and links to it instead of offering Start.
  const running = cycle.status === "draft" ? await findActiveCycle(user.id) : undefined;

  // Whether a second opinion is available is a server fact; the banner only
  // offers Regenerate when there is a model behind it to ask.
  return (
    <CycleEditor
      cycle={cycle}
      restrictionsNote={
        cycle.status === "draft" ? <DraftRestrictionsNote userId={user.id} /> : null
      }
      aiEnabled={env.ENABLE_AI}
      // Loads on the change panel are stored in kilograms and read in the
      // unit the profile chose; imperial with no profile row, as the column.
      unitSystem={status?.unitSystem ?? "imperial"}
      timeZone={status?.timezone ?? null}
      runningPlan={
        running === undefined
          ? null
          : {
              id: running.id,
              startsOn: running.startsOn,
              endsOn: running.endsOn,
              goal: running.goal,
            }
      }
      coachEntry={
        env.ENABLE_AI ? (
          <CoachEntry
            coachName={withCoachDefaults({ coachName: status?.coachName }).coachName}
            subtitle="Questions about this plan"
            testId="cycle-coach-entry"
            cycleId={cycle.id}
          />
        ) : null
      }
      changeMenu={
        // Every change to a live plan, each flow in a sheet of its own. The
        // flows wait for the device's queue to drain first; they read that
        // queue through the provider the `(app)` layout mounts.
        cycle.status === "active" ? (
          <PlanChangeMenu
            cycleId={cycle.id}
            // Absent rather than empty when the plan cannot offer a swap at
            // all: no profile availability, or a schedule the server will not
            // index.
            swap={
              swap?.ok
                ? {
                    revision: swap.expectedRevision,
                    startsOn: cycle.startsOn,
                    days: swap.options.map((option) => ({
                      date: option.date,
                      dayOffset: option.dayOffset,
                      name: option.name,
                      isRest: option.isRest,
                      trained: option.trained,
                      inPast: option.inPast,
                    })),
                  }
                : null
            }
            catchUp={
              catchUp?.ok && catchUp.missed.length > 0
                ? {
                    revision: catchUp.expectedRevision,
                    missed: catchUp.missed.map(({ date, name }) => ({ date, name })),
                  }
                : null
            }
            rewrite={
              rewrite?.ok
                ? {
                    revision: rewrite.expectedRevision,
                    today: rewrite.today,
                    unitSystem: status?.unitSystem ?? "imperial",
                  }
                : null
            }
            reset={{ revision: cycle.revision, aiEnabled: env.ENABLE_AI }}
            canEnd
            canDelete={canDelete}
          />
        ) : null
      }
      exitControl={
        // An ended plan can still be deleted if nobody trained on it.
        cycle.status === "archived" ? (
          <PlanExitControls cycleId={cycle.id} canEnd={false} canDelete={canDelete} />
        ) : null
      }
    />
  );
}
