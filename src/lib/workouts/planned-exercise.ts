import type {
  SnapshotActiveSessionPayload,
  SnapshotTodayPlanPayload,
} from "./snapshot";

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
        const target = session.exerciseLogs.find(
          (log) => log.id === slot.exerciseLogId,
        )?.targetSnapshot;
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
