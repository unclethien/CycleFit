import type {
  SnapshotActiveSessionPayload,
  SnapshotTodayPlanPayload,
} from "./snapshot";
import { targetSnapshotForDisplay } from "./target-copy";

type PlannedExercise = SnapshotTodayPlanPayload["plannedExercises"][number];

/**
 * The plan row an exercise in the session came from.
 *
 * Matched on `plannedExerciseId` first and on the exercise itself only as a
 * fallback: an exercise added mid-workout has no plan row, and a substitution
 * changes which exercise is being performed without changing which row it
 * replaced.
 *
 * Shared rather than duplicated because two callers now depend on the same
 * answer for different reasons — the logger reads the targets and the previous
 * performance off it, and the rest timer reads `restSeconds`. Two copies of a
 * fallback rule are how a timer comes to rest an exercise for a length the row
 * above it is not showing.
 */
export function plannedExerciseFor(
  plan: SnapshotTodayPlanPayload | null,
  log: Pick<
    SnapshotActiveSessionPayload["exerciseLogs"][number],
    "plannedExerciseId" | "exerciseId"
  >,
): SnapshotTodayPlanPayload["plannedExercises"][number] | null {
  if (plan === null) return null;

  return (
    plan.plannedExercises.find((planned) => planned.id === log.plannedExerciseId) ??
    plan.plannedExercises.find((planned) => planned.exerciseId === log.exerciseId) ??
    null
  );
}

/**
 * A plan row as it may be shown for the exercise performed in its slot.
 *
 * A substitution keeps the slot, so the row still holds the replaced
 * exercise's planned load and assistance, its last performance and the
 * engine's verdict on it. Those are another lift's and are dropped here; what
 * belongs to the slot stays: its exercise id (the record of what was planned),
 * set count, rep range, time, rest, group and progression strategy. A last
 * performance that names the exercise now in the slot is kept. The row itself
 * comes back when nothing was substituted, so a memoised card keeps its props.
 */
export function plannedForDisplay(
  planned: PlannedExercise | null,
  log: { exerciseId: string },
): PlannedExercise | null {
  if (planned === null || planned.exerciseId === log.exerciseId) return planned;

  const own = <T extends { exerciseId: string }>(value: T | null | undefined) =>
    value != null && value.exerciseId === log.exerciseId ? value : undefined;
  const {
    previousPerformanceSummary: _summary,
    previousSetLookup: _lookup,
    ...rest
  } = planned;
  const summary = own(planned.previousPerformanceSummary);
  const lookup = own(planned.previousSetLookup);
  return {
    ...rest,
    ...(summary === undefined ? {} : { previousPerformanceSummary: summary }),
    ...(lookup === undefined ? {} : { previousSetLookup: lookup }),
    previousPerformance: own(planned.previousPerformance) ?? null,
    prescription: null,
    targetLoadKg: null,
    targetAssistedLoadKg: null,
  };
}

/**
 * Resumed sessions use their original day even after Today changes or disappears.
 *
 * A workout begun outside the plan has no day and claims no planned exercise, so
 * it has no plan: it returns null rather than today's, because
 * `plannedExerciseFor` matches on the exercise and an unplanned bench press
 * would otherwise borrow today's bench targets, "Last" line and rest. A session
 * with no start context that has a day, or a log tied to a planned exercise, is
 * a planned workout from before contexts were frozen, and still reads today's.
 */
export function sessionPlanFor(
  session: SnapshotActiveSessionPayload | null,
  today: SnapshotTodayPlanPayload | null,
): SnapshotTodayPlanPayload | null {
  const context = session?.startContext;
  if (!context) return session !== null && isUnplanned(session) ? null : today;
  return {
    cycleId: context.cycleId,
    workoutDayId: context.workoutDayId,
    ...(context.planRevision === null ? {} : { planRevision: context.planRevision }),
    cycleStartsOn: context.plannedFor,
    date: context.plannedFor,
    dayOffset: 0,
    name: context.name,
    isRest: false,
    estimatedMinutes: null,
    notes: null,
    groups: context.groups,
    progress: { sessionsDone: 0, streakWeeks: 0 },
    plannedExercises: context.baseSlots
      .filter((slot) => context.acceptedSlotIds.includes(slot.id))
      .map((slot) => {
        const log = session.exerciseLogs.find((log) => log.id === slot.exerciseLogId);
        // What the slot captured about an exercise since swapped out is not the
        // substitute's: its last performance and verdict are left off the row.
        // The slot's own plan (sets, reps, rest, whether it records assistance)
        // stays; `plannedForDisplay` drops its loads where they are shown.
        const target = log === undefined ? undefined : targetSnapshotForDisplay(log);
        return {
          ...slot,
          sourceType: slot.sourceType ?? undefined,
          previousPerformance: target?.displayPreviousPerformance ?? null,
          previousPerformanceSummary: target?.displayPreviousSummary,
          previousSetLookup: target?.previousSetLookup,
          prescription: target?.displayPrescription ?? null,
        };
      }),
  };
}

/** No day, no start context to read, and no log that names a planned exercise. */
function isUnplanned(session: SnapshotActiveSessionPayload): boolean {
  return (
    session.workoutDayId === null &&
    session.exerciseLogs.every((log) => log.plannedExerciseId == null)
  );
}
