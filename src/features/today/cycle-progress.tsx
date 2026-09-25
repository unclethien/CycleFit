"use client";

import { Icon } from "@/components/icon";
import { useWorkoutSnapshot } from "@/features/workouts/use-workout-snapshot";
import { CYCLE_DAY_COUNT } from "@/lib/cycles/plan-input";

/**
 * Where the user is in the cycle: the day, the sessions finished, the run of
 * weeks with a workout in them.
 *
 * All three come off the snapshot's `todayPlan.progress`, so the card renders
 * in airplane mode from whatever the last refresh saved — the same source as
 * the workout card beside it, and never a request of its own. The server
 * counts the sessions and computes the streak (`weekStreak`), because the
 * client only ever holds today's plan and the open session, not the history
 * the streak is made of.
 */
export function CycleProgress() {
  const { snapshot } = useWorkoutSnapshot();
  const plan = snapshot?.todayPlan ?? null;

  if (plan === null) return null;

  const { sessionsDone, streakWeeks } = plan.progress;

  return (
    <section className="nx-box" aria-label="This cycle" data-testid="cycle-progress">
      <dl className="nx-cycleline tabular-nums">
        <div>
          <dt>Day</dt>
          <dd data-testid="cycle-day">
            {plan.dayOffset + 1} of {CYCLE_DAY_COUNT}
          </dd>
        </div>
        <div>
          <dt>Sessions</dt>
          <dd data-testid="cycle-sessions">{sessionsDone} done</dd>
        </div>
        <div data-active={streakWeeks > 0 || undefined}>
          <dt>
            <Icon name="flame" />
            Streak
          </dt>
          <dd data-testid="cycle-streak">
            {streakWeeks} {streakWeeks === 1 ? "week" : "weeks"}
          </dd>
        </div>
      </dl>
    </section>
  );
}
