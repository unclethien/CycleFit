import type { SessionMode } from "../progression/policies.ts";
// Type-only, and it has to stay that way: the adapter this comes from imports
// `@/lib/workouts/load-units`, which plain Node cannot resolve, so a value
// import here would break `scripts/backfill-records.ts`. A type import is
// erased before Node ever looks for the module.
import type { ExerciseModality } from "../progression/from-cyclefit.ts";
import {
  assistanceOnlyKg,
  estimateSetE1rm,
  externalLoadKg,
  isWorkingSet,
  type RecordSet,
} from "./e1rm.ts";

/**
 * Which records one session offers, and what it takes to beat one.
 *
 * A record row is the current best (DATA_MODEL.md "progression & records"), so
 * everything here answers two questions: what is the best this session did in
 * each category, and does it beat what is stored. Both are decided by `beats`,
 * once — the fold that picks a session's own winner is the same comparison the
 * write path uses against the stored row, so "highest" cannot mean one thing
 * inside a session and another across sessions.
 *
 * A tie never replaces. The stored row keeps the set that got there first,
 * which is what makes re-running the backfill and replaying a finish both
 * no-ops rather than a churn of identical values with new timestamps.
 *
 * Pure, and relative-imported with extensions for the reason `./e1rm.ts` gives.
 */

/**
 * The seven categories, in `personal_record_category` order.
 *
 * Spelled out rather than imported from the schema, because this module is pure
 * and must not pull Drizzle in behind it; a unit test pins the tuple against
 * the real Postgres enum so the two cannot disagree.
 */
export const RECORD_CATEGORIES = [
  "highest_load",
  "highest_e1rm",
  "most_reps_at_load",
  "longest_duration",
  "longest_distance",
  "fastest_pace",
  "least_assistance",
] as const;

export type RecordCategory = (typeof RECORD_CATEGORIES)[number];

/** A record this session could set, in the unit its column stores. */
export type RecordCandidate = {
  category: RecordCategory;
  /** kg, reps, seconds, metres, or seconds per kilometre — see the category. */
  value: number;
  /**
   * The qualifier a category needs: the load for `most_reps_at_load`, the reps
   * done at that assistance for `least_assistance`.
   */
  secondaryValue: number | null;
  setLogId: string;
  achievedAt: Date;
};

/** As much of a stored record as deciding "beaten" needs. */
export type RecordBest = {
  value: number;
  secondaryValue: number | null;
};

/**
 * How a modality is logged, and therefore which categories it can set.
 *
 * The same mapping as the progression engine's `sessionModeFor`, restated here
 * only because that module cannot be value-imported under Node; a unit test
 * asserts the two agree across the whole modality enum.
 */
export function recordModeFor(modality: ExerciseModality): SessionMode {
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

/** Matches the `numeric(…, 2)` columns these values land in. */
function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function toNumber(value: string | number | null | undefined): number {
  if (value == null) return 0;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function instantOf(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

/**
 * Seconds per kilometre — the pace convention `fastest_pace` stores, where
 * lower is faster. Distance is metres, as `set_logs.distance_m` holds it.
 */
function pacePerKm(durationSeconds: number, distanceM: number): number {
  return (durationSeconds * 1000) / distanceM;
}

/** True when `candidate` should replace `current`. Equal values do not. */
export function beats(
  current: RecordBest | null | undefined,
  candidate: RecordCandidate,
): boolean {
  if (current == null) return true;

  if (candidate.category === "fastest_pace") return candidate.value < current.value;

  if (candidate.category === "least_assistance") {
    // Less help is the better lift, the way a lower pace is. Only at the same
    // assistance does the rep count decide, and more reps wins.
    if (candidate.value !== current.value) return candidate.value < current.value;
    return (candidate.secondaryValue ?? 0) > (current.secondaryValue ?? 0);
  }

  if (candidate.category === "most_reps_at_load") {
    // Load first: more reps at a lighter weight is not the same record. Only
    // at the same load does the rep count decide.
    const candidateLoad = candidate.secondaryValue ?? 0;
    const currentLoad = current.secondaryValue ?? 0;
    if (candidateLoad !== currentLoad) return candidateLoad > currentLoad;
    return candidate.value > current.value;
  }

  return candidate.value > current.value;
}

/** The winner of one category, or null when the session offered nothing. */
function bestOf(candidates: readonly RecordCandidate[]): RecordCandidate | null {
  let best: RecordCandidate | null = null;
  for (const candidate of candidates) {
    if (best === null || beats(best, candidate)) best = candidate;
  }
  return best;
}

/**
 * The best this session did in each category the modality can set.
 *
 * Working sets only — a warm-up single is not a personal record, and an
 * unticked row is work that was planned and not done. Which categories a
 * modality offers follows how it is logged: load, reps and an estimate need a
 * load and a rep count; assisted work is measured by how little help it took;
 * a hold is measured in seconds; distance work is measured in metres and in how
 * long they took.
 */
export function recordCandidates(
  modality: ExerciseModality,
  sets: readonly RecordSet[],
): RecordCandidate[] {
  const working = sets.filter(isWorkingSet);
  const mode = recordModeFor(modality);

  const perCategory: (RecordCandidate | null)[] = [];

  if (mode === "reps") {
    const lifted = working
      .map((set) => ({ set, load: externalLoadKg(set), reps: set.reps ?? 0 }))
      .filter((row) => row.load > 0 && row.reps >= 1);

    perCategory.push(
      bestOf(
        lifted.map((row) => ({
          category: "highest_load" as const,
          value: round2(row.load),
          secondaryValue: null,
          setLogId: row.set.setLogId,
          achievedAt: instantOf(row.set.achievedAt),
        })),
      ),
      bestOf(
        working.flatMap((set) => {
          const estimate = estimateSetE1rm(set);
          return estimate === null
            ? []
            : [
                {
                  category: "highest_e1rm" as const,
                  value: estimate.valueKg,
                  secondaryValue: null,
                  setLogId: set.setLogId,
                  achievedAt: instantOf(set.achievedAt),
                },
              ];
        }),
      ),
      bestOf(
        lifted.map((row) => ({
          category: "most_reps_at_load" as const,
          value: row.reps,
          secondaryValue: round2(row.load),
          setLogId: row.set.setLogId,
          achievedAt: instantOf(row.set.achievedAt),
        })),
      ),
      bestOf(
        working.flatMap((set) => {
          const assistance = assistanceOnlyKg(set);
          const reps = set.reps ?? 0;
          return assistance === null || reps < 1
            ? []
            : [
                {
                  category: "least_assistance" as const,
                  value: round2(assistance),
                  secondaryValue: reps,
                  setLogId: set.setLogId,
                  achievedAt: instantOf(set.achievedAt),
                },
              ];
        }),
      ),
    );
  }

  if (mode === "time") {
    perCategory.push(
      bestOf(
        working
          .filter((set) => (set.durationSeconds ?? 0) > 0)
          .map((set) => ({
            category: "longest_duration" as const,
            value: set.durationSeconds ?? 0,
            secondaryValue: null,
            setLogId: set.setLogId,
            achievedAt: instantOf(set.achievedAt),
          })),
      ),
    );
  }

  if (mode === "cardio") {
    const travelled = working
      .map((set) => ({
        set,
        distanceM: toNumber(set.distanceM),
        durationSeconds: set.durationSeconds ?? 0,
      }))
      .filter((row) => row.distanceM > 0);

    perCategory.push(
      bestOf(
        travelled.map((row) => ({
          category: "longest_distance" as const,
          value: round2(row.distanceM),
          secondaryValue: null,
          setLogId: row.set.setLogId,
          achievedAt: instantOf(row.set.achievedAt),
        })),
      ),
      bestOf(
        travelled
          .filter((row) => row.durationSeconds > 0)
          .map((row) => ({
            category: "fastest_pace" as const,
            value: round2(pacePerKm(row.durationSeconds, row.distanceM)),
            secondaryValue: null,
            setLogId: row.set.setLogId,
            achievedAt: instantOf(row.set.achievedAt),
          })),
      ),
    );
  }

  return perCategory.filter(
    (candidate): candidate is RecordCandidate => candidate !== null,
  );
}
