import { freezePreviousPerformance } from "./freeze-previous-performance";
import { resolveDisplayedTargets } from "./set-entry";
import type { TargetSet } from "@/domain/workouts/exercise-target-snapshot";
import { needsManualSetProgression } from "@/domain/workouts/planned-set-prescription";
import { renderWhy } from "@/lib/progression/why-copy";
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
import {
  MAX_EXERCISE_LOGS_PER_SESSION,
  MAX_SET_LOGS_PER_EXERCISE,
} from "@/lib/workouts/operations";
import { sidesFor } from "@/lib/workouts/modality";
import {
  plannedSetFor,
  type PlannedSets,
} from "@/domain/workouts/planned-set-prescription";
import { newOperationId } from "@/lib/offline/uuid";
import { readPreparationFacts } from "@/lib/workouts/workout-preparation";
import {
  DURATION_ESTIMATOR_VERSION,
  PROTECTION_POLICY_VERSION,
  TIME_BUDGET_SELECTOR_VERSION,
  type TimeBudgetVariant,
} from "@/domain/workouts/time-budget-variant";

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
    exerciseNames?: readonly {
      id: string;
      name?: string;
      modality?: string;
      laterality?: string | null;
    }[];
    /**
     * An accepted shorter version of this same plan.
     *
     * Absent, this produces exactly what it always has: a version-1 context in
     * which every slot is accepted and carries a log. Present, the SAME base
     * slots are frozen — the whole original day, deferred rows included, with
     * their logical working sets intact — and only the accepted ones are given
     * exercise logs to write into. Deferred work is recorded as intent; it is
     * never materialized as rows nobody performed.
     */
    timeBudget?: {
      selection: TimeBudgetVariant;
      budgetMinutes: number;
      proof: string;
    };
    /**
     * This day was already finished and the person chose to do it again. Sent
     * on the start so the server can tell a deliberate repeat from a screen
     * that simply never learned the day was done.
     */
    repeat?: boolean;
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

  /**
   * Null for an ordinary start, where every slot is accepted. A set rather than
   * the array, because membership is asked once per slot and the answer decides
   * whether the slot gets a log at all.
   */
  const accepted = options.timeBudget
    ? new Set(options.timeBudget.selection.acceptedSlotIds)
    : null;

  const exerciseLogs: StartSessionPayload["exerciseLogs"] = [];

  /**
   * One pass over the day, building the log and the frozen slot together.
   *
   * Both are needed for every row — the frozen slot's logical working sets are
   * the original prescription, and a deferred slot has to state them too or the
   * review could not say how much work was set aside. Only the LOG is withheld.
   */
  const baseSlots = ordered.map((planned) => {
    const setLogs = materializeSetLogs(
      planned.sets,
      sidesFor(laterality.get(planned.exerciseId)),
      planned.plannedSets,
    );
    const exercise = options.exerciseNames?.find(
      (row) => row.id === planned.exerciseId,
    );
    const isAccepted = accepted === null || accepted.has(planned.id);
    const log = isAccepted
      ? {
          id: newOperationId(),
          plannedExerciseId: planned.id,
          exerciseId: planned.exerciseId,
          position: planned.position,
          targetSnapshot: {
            version: 1 as const,
            exerciseId: planned.exerciseId,
            plannedExerciseId: planned.id,
            modality: exercise?.modality ?? null,
            manual: needsManualSetProgression(planned.plannedSets),
            reason: renderWhy(planned.prescription?.why),
            previousSessionId: planned.previousPerformance?.sessionId ?? null,
            ...freezePreviousPerformance(planned.previousPerformance),
            displayPrescription: structuredClone(planned.prescription),
            sets: targetsFor(planned, setLogs),
          },
          setLogs,
        }
      : null;
    if (log) exerciseLogs.push(log);

    const {
      previousPerformance: _previous,
      prescription: _prescription,
      ...metadata
    } = planned;
    const working = setLogs.filter((set) => !(set.isWarmup ?? false));
    return {
      ...metadata,
      plannedSets: planned.plannedSets ?? null,
      exerciseLogId: log?.id ?? null,
      name: exercise?.name ?? "Exercise",
      modality: exercise?.modality ?? null,
      sourceType: planned.sourceType ?? null,
      laterality: exercise?.laterality ?? null,
      workingSets: [...new Set(working.map((set) => set.setNumber))].map(
        (setNumber) => ({
          setNumber,
          sides: working
            .filter((set) => set.setNumber === setNumber)
            .map((set) => set.side ?? ("both" as const)),
        }),
      ),
    };
  });

  const frozenPlan = {
    cycleId: plan.cycleId,
    workoutDayId: plan.workoutDayId,
    planRevision: plan.planRevision ?? null,
    plannedFor: plan.date,
    name: plan.name,
    groups: plan.groups,
    acceptedSlotIds: ordered
      .filter((row) => accepted === null || accepted.has(row.id))
      .map((row) => row.id),
    baseSlots,
  };

  const proofFacts = options.timeBudget
    ? readPreparationFacts(options.timeBudget.proof)
    : null;

  return {
    sessionId,
    payload: {
      cycleId: plan.cycleId,
      workoutDayId: plan.workoutDayId,
      ...(plan.planRevision === undefined ? {} : { planRevision: plan.planRevision }),
      plannedFor: plan.date,
      ...(options.repeat ? { repeat: true as const } : {}),
      startedAt: options.now.toISOString(),
      timezone: options.timezone,
      startContext: options.timeBudget
        ? {
            version: 2,
            ...frozenPlan,
            timeBudget: {
              budgetMinutes: options.timeBudget.budgetMinutes,
              selectorVersion: TIME_BUDGET_SELECTOR_VERSION,
              // The protection policy and estimator the proof was issued under,
              // not today's: a snapshot cached before either shipped still
              // carries the old one, and the server judges the start by what the
              // proof says.
              protectionPolicyVersion:
                proofFacts?.protectionPolicyVersion ?? PROTECTION_POLICY_VERSION,
              durationEstimatorVersion:
                proofFacts?.durationEstimatorVersion ?? DURATION_ESTIMATOR_VERSION,
              proof: options.timeBudget.proof,
              baseEstimatedMinutes: options.timeBudget.selection.baseEstimatedMinutes,
              acceptedEstimatedMinutes:
                options.timeBudget.selection.acceptedEstimatedMinutes,
              retainedUnitIds: options.timeBudget.selection.retainedUnitIds,
              deferredUnitIds: options.timeBudget.selection.deferredUnitIds,
            },
          }
        : { version: 1, ...frozenPlan },
      exerciseLogs,
    },
  };
}

/** One exercise picked for a workout outside the plan. */
export type FreestylePick = {
  id: string;
  modality: string;
  laterality?: string | null | undefined;
};

/**
 * The `start_session` tree for a workout the user chose exercise by exercise,
 * with no plan day behind it.
 *
 * What it sends is what the server's ad-hoc branch accepts: no cycle, no day,
 * and no `planRevision`, `plannedFor`, `startContext` or `repeat`. Every
 * exercise gets one empty row, or a left/right pair for a unilateral one, and
 * "Add set" does the rest.
 *
 * Each log still carries a captured target snapshot, with no values and every
 * source unknown. Without one the log would read as legacy evidence and be
 * graded against whatever the current plan says for that lift, which could
 * raise a planned target on the strength of a workout that never had one. With
 * it the progression engine reads the workout as not evaluable: never a hit,
 * never a miss. `manual` stays false because it means manual set progression,
 * not "no plan".
 *
 * Picks keep the order they were tapped in. A repeated id is dropped, the first
 * tap winning, because a log per exercise is what the logger and the server's
 * duplicate checks expect.
 */
export function materializeFreestyleSession(
  picks: readonly FreestylePick[],
  options: { now: Date; timezone: string },
): MaterializedSession {
  const unique = [...new Map(picks.map((pick) => [pick.id, pick])).values()];
  if (unique.length === 0) {
    throw new Error("Pick at least one exercise to log a workout.");
  }
  if (unique.length > MAX_EXERCISE_LOGS_PER_SESSION) {
    throw new Error(
      `A workout holds up to ${MAX_EXERCISE_LOGS_PER_SESSION} exercises.`,
    );
  }

  const exerciseLogs: StartSessionPayload["exerciseLogs"] = unique.map(
    (pick, position) => {
      const rows = setRowShapes(null, sidesFor(pick.laterality));
      return {
        id: newOperationId(),
        plannedExerciseId: null,
        exerciseId: pick.id,
        position,
        targetSnapshot: {
          version: 1 as const,
          exerciseId: pick.id,
          plannedExerciseId: null,
          modality: pick.modality,
          manual: false,
          reason: null,
          previousSessionId: null,
          displayPrescription: null,
          sets: targetsFor(null, rows),
        },
        setLogs: rows.map((shape) => ({ id: newOperationId(), ...shape })),
      };
    },
  );

  return {
    sessionId: newOperationId(),
    payload: {
      cycleId: null,
      workoutDayId: null,
      startedAt: options.now.toISOString(),
      timezone: options.timezone,
      exerciseLogs,
    },
  };
}

/**
 * The targets each of a planned exercise's sets opens with, exactly as a start
 * freezes them into the log, without starting anything. The Start tab prints
 * them so the numbers it promises are the numbers the logger opens with. No
 * ids are minted: nothing here becomes a row.
 */
export function openingTargets(
  planned: SnapshotTodayPlanPayload["plannedExercises"][number],
  laterality: string | null | undefined,
): TargetSet[] {
  return targetsFor(
    planned,
    setRowShapes(planned.sets, sidesFor(laterality), planned.plannedSets),
  );
}

function targetsFor(
  planned: SnapshotTodayPlanPayload["plannedExercises"][number] | null,
  rows: readonly {
    setNumber: number;
    isWarmup?: boolean | undefined;
    side?: "both" | "left" | "right" | undefined;
  }[],
): TargetSet[] {
  return rows.map((set) =>
    resolveDisplayedTargets({
      planned,
      setNumber: set.setNumber,
      side: set.side ?? "both",
      isWarmup: set.isWarmup ?? false,
    }),
  );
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
  return setRowShapes(sets, sides, plannedSets).map((shape) => ({
    id: newOperationId(),
    ...shape,
  }));
}

type SetRowShape = {
  setNumber: number;
  isWarmup?: true;
  side?: "left" | "right";
};

/** Which rows a planned exercise gets, before any of them has an id. */
function setRowShapes(
  sets: number | null,
  sides: readonly ("both" | "left" | "right")[],
  plannedSets?: PlannedSets | null,
): SetRowShape[] {
  const budget = Math.max(1, Math.floor(MAX_SET_ROWS_PER_EXERCISE / sides.length));
  const count = Math.min(Math.max(sets ?? DEFAULT_SET_COUNT, 1), budget);

  return Array.from({ length: count }, (_unused, index) =>
    sides.map((side) => ({
      setNumber: index + 1,
      ...(plannedSetFor(plannedSets, index + 1)?.role === "warmup"
        ? { isWarmup: true as const }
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
    ...(session.payload.startContext === undefined
      ? {}
      : { startContext: session.payload.startContext }),
    exerciseLogs: session.payload.exerciseLogs.map((log) => ({
      id: log.id,
      ...(log.targetSnapshot === undefined
        ? {}
        : { targetSnapshot: log.targetSnapshot }),
      plannedExerciseId: log.plannedExerciseId ?? null,
      exerciseId: log.exerciseId,
      position: log.position,
      substituted: false,
      substitutionReason: null,
      substitutedAt: null,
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
