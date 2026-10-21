import { readExerciseTargetSnapshot } from "@/domain/workouts/exercise-target-snapshot";

import {
  COACH_TARGET_WHY,
  OWN_TARGET_WHY,
  groupHistory,
  toGradingEntry,
  type HistorySetRow,
} from "./from-cyclefit";
import { readSession } from "./next-prescription";
import { DELOAD_AFTER, policyFor, type Policy } from "./policies";
import { mapStrategy } from "./strategy-map";

/**
 * Which exercises a workout would grade as a miss if it were finished now, and
 * what that does to the next target.
 *
 * Asked before the lifter ends a workout early, because ending it is what turns
 * an unticked set into a miss: an exercise whose captured target is gradeable
 * and which has any working set unticked is not a hit, even when nothing at all
 * was ticked (`isPerformed` in next-prescription.ts counts every graded entry as
 * a session, and `readSession` needs every set at its rep or time target).
 *
 * Nothing here re-derives grading. The rows go through `toGradingEntry` and
 * `readSession`, the same two functions the engine reads a finished workout
 * through, so a captured target that cannot be graded (manual, mixed, cardio,
 * legacy) is skipped here exactly because grading skips it. Only the sentence
 * about the consequence is chosen here, from the engine's own tables.
 *
 * Two things the engine decides from outside the session are asked of the
 * caller or read off the log: whether the lifter has performed the exercise
 * before (the engine answers "first", not a miss, for one never performed), and
 * whether the target was chosen by the lifter or Kai (the next workout then
 * holds that weight whatever the policy would have done).
 */

/** What one miss does to the next target. Repeated misses can go further. */
export type MissEffect =
  /** A wave week that came up short is run again. */
  | "repeat-week"
  /** The policy takes a step off on the first miss (`DELOAD_AFTER` of 1). */
  | "weight-down"
  /** A loaded lift: the weight does not go up. */
  | "weight-holds"
  /** Bodyweight, fixed-load or a set that logged no load: the target does not go up. */
  | "target-holds"
  /** A timed hold: the time does not go up. */
  | "time-holds";

export type FinishMiss = {
  exerciseId: string;
  policy: Exclude<Policy, "off">;
  effect: MissEffect;
};

/** The part of a set log the grading reads. */
type FinishSetLog = {
  setNumber: number;
  isWarmup: boolean;
  completed: boolean;
  side: "both" | "left" | "right";
  loadKg: string | null;
  addedLoadKg: string | null;
  assistedLoadKg: string | null;
  reps: number | null;
  durationSeconds: number | null;
};

/** An exercise log of the open workout, as the offline snapshot carries it. */
export type FinishLog = {
  id: string;
  plannedExerciseId: string | null;
  exerciseId: string;
  position: number;
  painFlag: boolean;
  /** Unvalidated: `readExerciseTargetSnapshot` decides whether it is usable. */
  targetSnapshot?: unknown;
  setLogs: readonly FinishSetLog[];
};

/**
 * The strategy the plan row now carries for a log, or null when the log has no
 * plan row. Grading reads the plan's current strategy, so this is asked first;
 * the policy frozen into the log's target is only the fallback.
 */
type StrategyOf = (log: FinishLog) => string | null | undefined;

/** Whether an earlier, finished workout performed the exercise this log is of. */
type PerformedBefore = (log: FinishLog) => boolean;

/** The row a set-less exercise log reads as, which is what the server's left join gives. */
const NO_SET_ROW: Pick<
  HistorySetRow,
  | "setNumber"
  | "side"
  | "isWarmup"
  | "completed"
  | "loadKg"
  | "addedLoadKg"
  | "assistedLoadKg"
  | "reps"
  | "durationSeconds"
> = {
  setNumber: 0,
  side: "both",
  isWarmup: false,
  completed: false,
  loadKg: null,
  addedLoadKg: null,
  assistedLoadKg: null,
  reps: null,
  durationSeconds: null,
};

/**
 * The weight was chosen by the lifter or Kai. The next workout then holds that
 * weight (`explicitPrescription`), so a miss neither lowers it nor repeats a
 * wave week. Read from the reason frozen into the log's target.
 */
function isChosenTarget(logs: readonly FinishLog[]): boolean {
  return logs.some((log) => {
    const why = readExerciseTargetSnapshot(log.targetSnapshot)?.displayPrescription
      ?.why;
    return why?.[0] === OWN_TARGET_WHY || why?.[0] === COACH_TARGET_WHY;
  });
}

function policyOfExercise(
  logs: readonly FinishLog[],
  strategyOf: StrategyOf,
): { policy: Policy; repsOnly: boolean } | null {
  for (const log of logs) {
    const strategy = strategyOf(log);
    if (strategy != null) return mapStrategy(strategy);
  }
  for (const log of logs) {
    const frozen = readExerciseTargetSnapshot(log.targetSnapshot)?.displayPrescription;
    if (frozen) return { policy: frozen.policy, repsOnly: false };
  }
  return null;
}

function effectOf(args: {
  policy: Exclude<Policy, "off">;
  mode: "reps" | "time" | "cardio";
  weight: number;
  repsOnly: boolean;
}): MissEffect {
  const { policy, mode, weight, repsOnly } = args;
  if (policy === "wave") return "repeat-week";
  if (mode === "time") return "time-holds";
  // The two share-of-a-maximum policies are read before the engine looks at
  // the logged load, so a fully unticked lift is still a held weight there.
  if (policy === "percentage" || policy === "tm") return "weight-holds";
  if (weight <= 0 || repsOnly) return "target-holds";
  return DELOAD_AFTER[policy] <= 1 ? "weight-down" : "weight-holds";
}

export function missesIfFinished(input: {
  logs: readonly FinishLog[];
  strategyOf: StrategyOf;
  performedBefore: PerformedBefore;
}): FinishMiss[] {
  const byExercise = new Map<string, FinishLog[]>();
  for (const log of [...input.logs].sort((a, b) => a.position - b.position)) {
    const group = byExercise.get(log.exerciseId) ?? [];
    group.push(log);
    byExercise.set(log.exerciseId, group);
  }

  const misses: FinishMiss[] = [];
  for (const [exerciseId, logs] of byExercise) {
    // A painful exercise is neither a hit nor a miss (`prescribe`).
    if (logs.some((log) => log.painFlag)) continue;

    const resolved = policyOfExercise(logs, input.strategyOf);
    if (resolved === null) continue;

    // Nothing ticked on an exercise never performed before is the engine's
    // "first", not a miss: the history it reads has no session performing it.
    const ticked = logs.some((log) =>
      log.setLogs.some((set) => set.completed && !set.isWarmup),
    );
    if (!ticked && !logs.some(input.performedBefore)) continue;

    const rows: HistorySetRow[] = logs.flatMap((log) =>
      (log.setLogs.length === 0 ? [NO_SET_ROW] : log.setLogs).map((set) => ({
        exerciseId,
        exerciseLogId: log.id,
        targetSnapshot: log.targetSnapshot,
        side: set.side,
        sessionId: "open",
        startedAt: "1970-01-01T00:00:00.000Z",
        setNumber: set.setNumber,
        isWarmup: set.isWarmup,
        completed: set.completed,
        loadKg: set.loadKg,
        addedLoadKg: set.addedLoadKg,
        assistedLoadKg: set.assistedLoadKg,
        reps: set.reps,
        durationSeconds: set.durationSeconds,
        painFlag: false,
      })),
    );
    const session = groupHistory(rows).get(exerciseId)?.[0];
    if (session === undefined) continue;

    const entry = toGradingEntry(session, "kg");
    if (entry.evaluation !== "graded") continue;
    // Only what finishing now decides: a set left unticked. An exercise whose
    // every set is ticked is graded the same whenever the workout ends.
    if (entry.sets.every((set) => set.done)) continue;

    const policy = policyFor({
      mode: entry.target?.mode,
      policy: resolved.policy,
    });
    if (policy === "off") continue;

    const graded = readSession(entry);
    if (graded.ok) continue;

    const effect = effectOf({
      policy,
      mode: graded.mode,
      weight: graded.weight,
      repsOnly: resolved.repsOnly,
    });
    misses.push({
      exerciseId,
      policy,
      effect:
        (effect === "weight-down" || effect === "repeat-week") && isChosenTarget(logs)
          ? "weight-holds"
          : effect,
    });
  }
  return misses;
}
