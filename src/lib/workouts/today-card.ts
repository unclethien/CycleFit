import { stalePlanDate } from "@/lib/dates/profile-today";
import { readProfileTimeZone } from "@/lib/offline/workout-readiness";
import type { TodayCompletion } from "@/lib/workouts/active-session";
import type {
  SnapshotPreferencesPayload,
  SnapshotTodayPlanPayload,
  WorkoutSnapshotPayload,
} from "@/lib/workouts/snapshot";

type DraftCyclePayload = NonNullable<SnapshotPreferencesPayload["draftCycle"]>;

/**
 * What Today's workout box says when no session is under way: one of a handful
 * of states, decided in one place so Today and the logger's Start tab cannot
 * disagree about the day.
 *
 * - `upcoming`: a cycle waiting for its first day.
 * - `ended-cycle`: the cycle ran out and nobody has reviewed it.
 * - `draft`: no live cycle, but a plan was built and never started.
 * - `none`: nothing planned at all.
 * - `stale-day`: the saved plan is for another day, so nothing on it is a claim
 *   about today. `startable` says whether it was a workout still to do.
 * - `moved-done`: the day was trained for another date and has since moved to
 *   this one. The server says so by naming the finished session.
 * - `done`: the day was trained for this date, whether or not the plan was
 *   edited afterwards, so a deliberate second go is still on offer.
 * - `catch-up`: a skipped workout could be brought to today. Today's own day
 *   (a rest day or a workout to start) still follows it; it loses to every
 *   state above, so a day already done or a plan for another date never shows it.
 * - `rest`: a rest day.
 * - `start`: a workout to begin.
 *
 * A pure function of what the device holds, so every state — including the
 * ones that only occur around midnight — is testable without a clock or a
 * screen.
 */
export type TodayCard =
  | { kind: "upcoming"; startsOn: string; followsEarlier: boolean }
  | { kind: "ended-cycle"; endsOn: string }
  | { kind: "draft"; draft: DraftCyclePayload }
  | { kind: "none" }
  | {
      kind: "stale-day";
      plan: SnapshotTodayPlanPayload;
      planDate: string;
      startable: boolean;
    }
  | { kind: "moved-done"; plan: SnapshotTodayPlanPayload }
  | { kind: "done"; plan: SnapshotTodayPlanPayload; completion: TodayCompletion }
  | {
      kind: "catch-up";
      plan: SnapshotTodayPlanPayload;
      /** Skipped workouts, most recent first; the first is the one to offer. */
      missed: { date: string; name: string | null }[];
    }
  | { kind: "rest"; plan: SnapshotTodayPlanPayload }
  | { kind: "start"; plan: SnapshotTodayPlanPayload };

export function todayCardFor(input: {
  snapshot: WorkoutSnapshotPayload | null;
  /** From the queue and the snapshot together; see `resolveCompletionToday`. */
  completion: TodayCompletion | null;
  now: Date;
}): TodayCard {
  const { snapshot, completion, now } = input;
  const plan = snapshot?.todayPlan ?? null;

  if (plan === null) {
    const upcoming = snapshot?.preferences.upcomingCycleStartsOn ?? null;
    if (upcoming !== null) {
      return {
        kind: "upcoming",
        startsOn: upcoming,
        followsEarlier: snapshot?.preferences.upcomingCycleHasEarlierPlan === true,
      };
    }
    const ended = snapshot?.preferences.endedCycleEndsOn ?? null;
    if (ended !== null) return { kind: "ended-cycle", endsOn: ended };
    const draft = snapshot?.preferences.draftCycle ?? null;
    if (draft !== null) return { kind: "draft", draft };
    return { kind: "none" };
  }

  const planDate = stalePlanDate(plan.date, readProfileTimeZone(snapshot), now);
  if (planDate !== null) {
    return {
      kind: "stale-day",
      plan,
      planDate,
      startable: !plan.isRest && !plan.completedSessionId && completion === null,
    };
  }

  if (plan.completedSessionId) return { kind: "moved-done", plan };
  if (completion !== null) return { kind: "done", plan, completion };
  // Without the revision the server cannot be asked about the plan, so a copy
  // that never said which one it is offers nothing.
  if (plan.catchUp && plan.catchUp.missed.length > 0 && plan.planRevision !== undefined)
    return { kind: "catch-up", plan, missed: plan.catchUp.missed };
  if (plan.isRest) return { kind: "rest", plan };
  return { kind: "start", plan };
}

/**
 * Whether Today and the Start tab offer "Log a workout" beside this card.
 *
 * It is offered on every day with nothing to start: a rest day, nothing
 * planned, an unstarted draft, a plan that begins later, a finished cycle, a
 * moved workout already done, a catch-up on a rest day, and an old plan that is
 * no workout. It is not offered where a workout waits to be started, or on a
 * finished day, where "Start another" is the way on.
 *
 * One exception: a day to start that holds no exercises (a manual plan can
 * save one). Start there opens a workout with nothing to log, so the way to
 * log something is offered beside it.
 */
export function offersFreestyle(card: TodayCard): boolean {
  switch (card.kind) {
    case "rest":
    case "upcoming":
    case "ended-cycle":
    case "draft":
    case "none":
    case "moved-done":
      return true;
    case "done":
      return false;
    case "catch-up":
      return card.plan.isRest || card.plan.plannedExercises.length === 0;
    case "stale-day":
      return !card.startable || card.plan.plannedExercises.length === 0;
    case "start":
      return card.plan.plannedExercises.length === 0;
  }
}
