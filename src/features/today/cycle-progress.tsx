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
    <section className="card" aria-label="This cycle" data-testid="cycle-progress">
      <h2>This cycle</h2>
      <div className="stats">
        <div className="stat">
          <div className="l">Day</div>
          <div className="v" data-testid="cycle-day">
            {plan.dayOffset + 1}
            <span className="unit"> of {CYCLE_DAY_COUNT}</span>
          </div>
        </div>
        <div className="stat">
          <div className="l">Sessions</div>
          <div className="v" data-testid="cycle-sessions">
            {sessionsDone}
            <span className="unit"> done</span>
          </div>
        </div>
        <div className="stat">
          <div className="l">Streak</div>
          <div className="v" data-testid="cycle-streak">
            <Icon name="flame" style={{ color: "var(--orange)" }} />
            {streakWeeks}
            <span className="unit"> {streakWeeks === 1 ? "week" : "weeks"}</span>
          </div>
        </div>
      </div>
    </section>
  );
}
