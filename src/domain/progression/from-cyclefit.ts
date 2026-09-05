import { fromKilograms, toKilograms } from "@/lib/workouts/load-units";

import type {
  ExerciseConfig,
  LoggedEntry,
  LoggedSet,
  PrescriptionInput,
} from "./next-prescription";
import type { Policy, SessionMode, Unit } from "./policies";
import { mapStrategy } from "./strategy-map";

/**
 * CycleFit's rows → the engine's inputs.
 *
 * The engine was written against openGym's store, where one entry is one
 * exercise on one routine day. CycleFit spreads the same information across
 * `workout_sessions`, `exercise_logs` and `set_logs`, keeps every load in
 * kilograms and stores `numeric` columns as text. Everything that bridges those
 * two shapes lives here, so the engine stays a pure function of plain numbers
 * and the server layer stays a query.
 *
 * Pure and browser-safe: no Drizzle, no `server-only`. The server hands in rows;
 * a test hands in literals.
 */

/** A Postgres `numeric` however it arrives: text off the wire, or a number. */
type NumericValue = string | number | null | undefined;

/** The `exercises.modality` enum, spelled out so this module needs no schema. */
export type ExerciseModality =
  "strength" | "bodyweight" | "timed" | "distance" | "cardio" | "isometric";

/** One `set_logs` row joined to its session, as the history query returns it. */
export type HistorySetRow = {
  exerciseId: string;
  sessionId: string;
  startedAt: string | Date;
  setNumber: number;
  isWarmup: boolean;
  completed: boolean;
  loadKg: NumericValue;
  addedLoadKg: NumericValue;
  assistedLoadKg: NumericValue;
  reps: number | null;
  durationSeconds: number | null;
};

/** One exercise's sets from one finished session. */
export type HistorySession = {
  sessionId: string;
  /** ISO instant the session started. */
  performedAt: string;
  sets: HistorySetRow[];
};

/** The columns of a planned exercise the engine reads. */
export type PlannedTargets = {
  sets: number | null;
  repMin: number | null;
  repMax: number | null;
  targetDurationSeconds: number | null;
  progressionStrategy: string;
  /** `planned_exercises.progression_config`, unvalidated jsonb. */
  progressionConfig?: unknown;
};

/** What the exercise itself contributes: how it is logged and what it works. */
export type ExerciseFacts = {
  modality: ExerciseModality;
  /** Slugs of the `role = 'target'` muscle groups, e.g. `back`, `legs`. */
  targetMuscleSlugs: readonly string[];
};

const num = (value: NumericValue): number => {
  if (value == null) return 0;
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};

/**
 * The external load on one set, in kilograms. A bodyweight movement logs no
 * `load_kg`; what it adds with a belt counts for it and what a machine takes
 * off counts against it, so assisted work comes out negative and the engine
 * reads it — correctly — as nothing to add or remove.
 */
export function loggedWeightKg(row: HistorySetRow): number {
  return num(row.loadKg) + num(row.addedLoadKg) - num(row.assistedLoadKg);
}

/**
 * Flat history rows → sessions per exercise, oldest first, sets in order.
 * Order is imposed here rather than trusted from the query, because the engine
 * reads "the last session" positionally.
 */
export function groupHistory(
  rows: readonly HistorySetRow[],
): Map<string, HistorySession[]> {
  const byExercise = new Map<string, Map<string, HistorySession>>();

  for (const row of rows) {
    const sessions =
      byExercise.get(row.exerciseId) ?? new Map<string, HistorySession>();
    byExercise.set(row.exerciseId, sessions);
    const session = sessions.get(row.sessionId) ?? {
      sessionId: row.sessionId,
      performedAt: instantOf(row.startedAt),
      sets: [],
    };
    sessions.set(row.sessionId, session);
    session.sets.push(row);
  }

  const out = new Map<string, HistorySession[]>();
  for (const [exerciseId, sessions] of byExercise) {
    const ordered = [...sessions.values()].sort(
      (a, b) =>
        a.performedAt.localeCompare(b.performedAt) ||
        a.sessionId.localeCompare(b.sessionId),
    );
    for (const session of ordered) {
      session.sets.sort((a, b) => a.setNumber - b.setNumber);
    }
    out.set(exerciseId, ordered);
  }
  return out;
}

function instantOf(value: string | Date): string {
  return typeof value === "string" ? value : value.toISOString();
}

/**
 * One session as the engine sees it, in the user's unit.
 *
 * Warm-ups are dropped: they are never judged against the target. An unticked
 * working set stays, unticked — the engine counts it as a miss, which is what
 * "planned three, did two" is. No per-session target is recorded, so the engine
 * judges every past session against the exercise's current plan.
 */
export function toLoggedEntry(session: HistorySession, unit: Unit): LoggedEntry {
  const sets: LoggedSet[] = session.sets
    .filter((row) => !row.isWarmup)
    .map((row) => ({
      done: row.completed,
      weight: fromKilograms(loggedWeightKg(row), unit),
      reps: row.reps,
      seconds: row.durationSeconds,
    }));
  return { date: session.performedAt, sets };
}

/** How a modality is logged, and therefore which policies can drive it. */
export function sessionModeFor(modality: ExerciseModality): SessionMode {
  switch (modality) {
    case "timed":
    case "isometric":
      return "time";
    case "distance":
    case "cardio":
      return "cardio";
    default:
      return "reps";
  }
}

/**
 * Target muscle groups where a 5 kg jump is normal rather than brutal —
 * openGym's list (upper legs, lower legs, back, hips, glutes) in CycleFit's
 * taxonomy. Back is deliberately on it: a row or a deadlift moves in fives even
 * though the region column files it under the upper body.
 *
 * The slugs are `slugify` of the import workbook's Target Muscle Group column,
 * whose whole vocabulary is: quadriceps, shoulders, abdominals, back, glutes,
 * chest, biceps, triceps, hip-flexors, calves, hamstrings, forearms, abductors,
 * adductors, trapezius, shins. Anything not listed here reads as upper body.
 */
export const HEAVY_TARGET_GROUPS: readonly string[] = [
  "back",
  "quadriceps",
  "hamstrings",
  "glutes",
  "calves",
  "shins",
  "hip-flexors",
  "adductors",
  "abductors",
];

/** Upper body for the purposes of the default increment: not a heavy group. */
export function isUpperBody(targetMuscleSlugs: readonly string[]): boolean {
  return !targetMuscleSlugs.some((slug) => HEAVY_TARGET_GROUPS.includes(slug));
}

/**
 * The per-exercise step from `progression_config`, in the unit the engine is
 * working in. Reads the keys PROGRESSION_ENGINE.md names — `incrementKg`,
 * `incrementLb`, `incrementSeconds` — and converts a load step given in the
 * other unit rather than ignoring it. Absent or non-positive means "use the
 * default", which is what the engine does with undefined.
 */
export function readIncrement(
  config: unknown,
  unit: Unit,
  mode: SessionMode,
): number | undefined {
  const rec = asRecord(config);
  if (mode === "time") return positive(rec.incrementSeconds);

  const own = positive(unit === "kg" ? rec.incrementKg : rec.incrementLb);
  if (own !== undefined) return own;

  const other = positive(unit === "kg" ? rec.incrementLb : rec.incrementKg);
  if (other === undefined) return undefined;
  return unit === "kg" ? toKilograms(other, "lb") : fromKilograms(other, "lb");
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function positive(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : undefined;
}

/**
 * The plan as the engine reads it. The rep target is the top of the range —
 * for linear work the range is a point, for double progression it is where the
 * weight goes up.
 */
export function toExerciseConfig(
  planned: PlannedTargets,
  facts: ExerciseFacts,
  unit: Unit,
): ExerciseConfig {
  const mode = sessionModeFor(facts.modality);
  const { policy, repsOnly } = mapStrategy(planned.progressionStrategy);
  return {
    mode,
    policy,
    sets: planned.sets,
    reps: planned.repMax ?? planned.repMin,
    repsMin: planned.repMin,
    repsMax: planned.repMax,
    seconds: planned.targetDurationSeconds,
    increment: readIncrement(planned.progressionConfig, unit, mode),
    isUpper: isUpperBody(facts.targetMuscleSlugs),
    repsOnly,
  };
}

/** Everything `nextPrescription` needs for one planned exercise. */
export function toPrescriptionInput(input: {
  planned: PlannedTargets;
  facts: ExerciseFacts;
  /** This exercise's finished sessions, oldest first. */
  sessions: readonly HistorySession[];
  unit: Unit;
  cyclePolicy?: Policy | null | undefined;
}): PrescriptionInput {
  return {
    config: toExerciseConfig(input.planned, input.facts, input.unit),
    entries: input.sessions.map((session) => toLoggedEntry(session, input.unit)),
    unit: input.unit,
    cyclePolicy: input.cyclePolicy,
  };
}
