/**
 * Turning today's plan into the session tree the workout begins from.
 *
 * `start_session` carries the whole materialized tree because the client mints
 * every id in it (operations.ts): a workout begun in airplane mode has to
 * reference ids it already holds, since the server cannot expand a plan and
 * hand ids back to a phone with no network — and every later operation in the
 * session targets these same ids.
 *
 * Pure, and separate from the screen that calls it, because what it produces is
 * the input to every subsequent operation in the workout. A mistake here is not
 * a rendering bug; it is a session whose set rows never line up with the plan
 * that produced them.
 */
import type {
  SnapshotTodayPlanPayload,
  WorkoutSnapshotPayload,
} from "@/lib/workouts/snapshot";
import type { OperationOf } from "@/lib/workouts/operations";
import { MAX_SET_LOGS_PER_EXERCISE } from "@/lib/workouts/operations";
import { sidesFor } from "@/lib/workouts/modality";
import {
  plannedSetFor,
  type PlannedSets,
} from "@/domain/workouts/planned-set-prescription";
import { newOperationId } from "@/lib/offline/uuid";

type StartSessionPayload = OperationOf<"start_session">["payload"];

/**
 * A planned exercise with no `sets` still gets one row.
 *
 * The alternative is an exercise that appears in the workout with nothing to
 * tap, which reads as a bug to the person holding the phone. One row is the
 * smallest thing they can act on, and `add_set` covers wanting more.
 */
const DEFAULT_SET_COUNT = 1;

/**
 * The budget is ROWS, not planned sets, because a unilateral exercise spends
 * two rows on every one of them.
 *
 * `MAX_SET_LOGS_PER_EXERCISE` is the operation schema's own limit, so exceeding
 * it does not degrade — `start_session` fails to parse and the workout cannot
 * begin at all. Clamping against the same constant the schema uses is what
 * makes an over-long plan produce a short session rather than no session.
 */
const MAX_SET_ROWS_PER_EXERCISE = MAX_SET_LOGS_PER_EXERCISE;

export type MaterializedSession = {
  /** The session id — `start_session`'s `entityId`, and the queue group. */
  sessionId: string;
  payload: StartSessionPayload;
};

export function materializeSession(
  plan: SnapshotTodayPlanPayload,
  options: {
    now: Date;
    timezone: string;
    /**
     * The snapshot's exercise names, read only for `laterality` — which decides
     * whether a planned set becomes one row or a left/right pair. Absent, every
     * exercise materializes bilaterally, which is what a snapshot cached before
     * the field existed reads back as.
     */
    exerciseNames?: readonly { id: string; laterality?: string | null }[];
  },
): MaterializedSession {
  const sessionId = newOperationId();

  /**
   * Ordered by the plan's own `position` rather than by array order. The
   * snapshot arrives sorted, but the session tree outlives the array it came
   * from and `position` is what the server stores — sorting here means the two
   * cannot disagree if a later read ever returns them in another order.
   */
  const ordered = [...plan.plannedExercises].sort((a, b) => a.position - b.position);

  const laterality = new Map(
    (options.exerciseNames ?? []).map((exercise) => [
      exercise.id,
      exercise.laterality ?? null,
    ]),
  );

  return {
    sessionId,
    payload: {
      cycleId: plan.cycleId,
      workoutDayId: plan.workoutDayId,
      ...(plan.planRevision === undefined ? {} : { planRevision: plan.planRevision }),
      plannedFor: plan.date,
      startedAt: options.now.toISOString(),
      timezone: options.timezone,
      exerciseLogs: ordered.map((planned) => ({
        id: newOperationId(),
        plannedExerciseId: planned.id,
        exerciseId: planned.exerciseId,
        position: planned.position,
        setLogs: materializeSetLogs(
          planned.sets,
          sidesFor(laterality.get(planned.exerciseId)),
          planned.plannedSets,
        ),
      })),
    },
  };
}

/**
 * Empty rows, one per planned set.
 *
 * Deliberately carrying no measurements: the plan's targets are what the logger
 * prefills its controls from, and writing them into the set row here would make
 * an untouched set indistinguishable from one the user actually performed at
 * exactly the target. `completed` stays absent until a tap says otherwise.
 */
function materializeSetLogs(
  sets: number | null,
  sides: readonly ("both" | "left" | "right")[],
  plannedSets?: PlannedSets | null,
): StartSessionPayload["exerciseLogs"][number]["setLogs"] {
  const budget = Math.max(1, Math.floor(MAX_SET_ROWS_PER_EXERCISE / sides.length));
  const count = Math.min(Math.max(sets ?? DEFAULT_SET_COUNT, 1), budget);

  return Array.from({ length: count }, (_unused, index) =>
    sides.map((side) => ({
      id: newOperationId(),
      setNumber: index + 1,
      ...(plannedSetFor(plannedSets, index + 1)?.role === "warmup"
        ? { isWarmup: true }
        : {}),
      // Omitted for a bilateral row: the column defaults to `both`, and saying
      // so explicitly would put a field on every ordinary set that means
      // nothing. A side is only ever written where it distinguishes two rows.
      ...(side === "both" ? {} : { side }),
    })),
  ).flat();
}

/**
 * The same session as the snapshot represents it.
 *
 * The queue write makes the workout durable, but the logger reads the snapshot
 * — so without this the session would exist on disk in a form the screen that
 * has to render it offline cannot see, and starting a workout in airplane mode
 * would land on an empty logger.
 *
 * Written from the materialized payload rather than re-derived from the plan,
 * so the ids the queue will send and the ids the screen renders are the same
 * ones by construction.
 */
export function sessionSnapshotFrom(
  session: MaterializedSession,
): NonNullable<WorkoutSnapshotPayload["activeSession"]> {
  return {
    id: session.sessionId,
    cycleId: session.payload.cycleId ?? null,
    workoutDayId: session.payload.workoutDayId ?? null,
    startedAt: session.payload.startedAt,
    timezone: session.payload.timezone ?? null,
    energy: session.payload.energy ?? null,
    soreness: session.payload.soreness ?? null,
    notes: session.payload.notes ?? null,
    exerciseLogs: session.payload.exerciseLogs.map((log) => ({
      id: log.id,
      plannedExerciseId: log.plannedExerciseId ?? null,
      exerciseId: log.exerciseId,
      position: log.position,
      substituted: false,
      substitutionReason: null,
      painFlag: false,
      notes: log.notes ?? null,
      setLogs: log.setLogs.map((set) => ({
        id: set.id,
        exerciseLogId: log.id,
        setNumber: set.setNumber,
        isWarmup: set.isWarmup ?? false,
        completed: set.completed ?? false,
        side: set.side ?? "both",
        loadKg: null,
        addedLoadKg: null,
        assistedLoadKg: null,
        bodyweightKg: null,
        reps: null,
        durationSeconds: null,
        distanceM: null,
        speedKmh: null,
        inclinePct: null,
        rir: null,
        rpe: null,
        effortScale: null,
        entryUnit: null,
        completedAt: set.completedAt ?? null,
      })),
    })),
  };
}
