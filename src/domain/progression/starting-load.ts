import {
  needsManualSetProgression,
  readPlannedSets,
} from "@/domain/workouts/planned-set-prescription";
import { REFERENCE_MAX_STRATEGIES } from "@/domain/progression/strategy-map";
import { setVariantFor, variantHasField } from "@/lib/workouts/modality";

import {
  groupHistory,
  prescribe,
  type ExerciseFacts,
  type HistorySession,
  type HistorySetRow,
  type PlannedTargets,
} from "./from-cyclefit";
import type { Unit } from "./policies";

/**
 * Where a new exercise's first working weight comes from, and how Today's
 * prescription finds the same number (docs/PROGRESSION_ENGINE.md).
 *
 * One history function feeds both. A planned row asks for the sessions of the
 * SAME day name first (Pull reads recent Pull days), then any day's sessions of
 * that exercise, then nothing; the engine turns whichever it got into the next
 * target. Seeding a new plan and prescribing Today are therefore one
 * computation, so the plan, the review and the logger show one number.
 *
 * Pure and browser-safe: no Drizzle, no `server-only`.
 */

/**
 * How old a session may be and still count. Past this, a lift is a stranger
 * again: the same-day answer falls through to any day under the same cutoff,
 * and then to no load at all.
 */
export const SEED_HISTORY_MAX_AGE_DAYS = 42;

/** How many of the matched sessions a source line names ("your last 3 Pull days"). */
export const SOURCE_NAMED_SESSIONS = 3;

export type RowHistorySource = "same_day" | "any_day";

/** One exercise's finished sessions as a planned row reads them, oldest first. */
export type RowHistory = {
  source: RowHistorySource;
  sessions: HistorySession[];
  /**
   * Set when the newest session is another day's, appended only because it
   * flagged pain: it makes the engine hold, and it is not one of the named days.
   */
  carriedPain?: true;
};

/** A history row tagged with whether its session ran on a day of the asked name. */
export type TaggedHistoryRow = HistorySetRow & { sameDay: boolean };

/** The earliest session start that still counts, for a clock handed in by the caller. */
export function historySinceOf(now: Date): Date {
  return new Date(now.getTime() - SEED_HISTORY_MAX_AGE_DAYS * 86_400_000);
}

/**
 * A session the engine counts as having happened: at least one working set
 * ticked off. The same test the engine applies, so "your last 3 days" never
 * names a session that left every set blank.
 */
function performed(session: HistorySession): boolean {
  return session.sets.some((row) => !row.isWarmup && row.completed);
}

/** How many of these sessions performed the exercise. */
export function performedSessionCount(sessions: readonly HistorySession[]): number {
  return sessions.filter(performed).length;
}

/**
 * Picks each exercise's history from what the query returned: the same-named
 * days when any of them performed it, else every day's. An exercise nothing
 * performed is absent, so a caller reading `.get()` sees "no history".
 *
 * Pain travels across day names. The engine holds only when the newest session
 * it is given flagged pain, so a same-day history whose newest session is older
 * than another day's painful one would prescribe an increase over a flag nobody
 * has cleared. That one session is appended, and nothing else about the other
 * days (how a lift felt, how it went) is carried over.
 */
export function chooseRowHistory(
  rows: readonly TaggedHistoryRow[],
): Map<string, RowHistory> {
  const sameDay = groupHistory(rows.filter((row) => row.sameDay));
  const anyDay = groupHistory(rows);

  const out = new Map<string, RowHistory>();
  for (const [exerciseId, sessions] of anyDay) {
    const same = sameDay.get(exerciseId) ?? [];
    if (same.some(performed)) {
      const newest = sessions[sessions.length - 1];
      const carry =
        newest !== undefined &&
        newest.painFlag &&
        !same.some((session) => session.sessionId === newest.sessionId);
      out.set(
        exerciseId,
        carry
          ? { source: "same_day", sessions: [...same, newest], carriedPain: true }
          : { source: "same_day", sessions: same },
      );
    } else if (sessions.some(performed)) {
      out.set(exerciseId, { source: "any_day", sessions });
    }
  }
  return out;
}

/** How many sessions of the history's own source performed the exercise. */
export function namedSessionCount(history: RowHistory): number {
  return performedSessionCount(
    history.carriedPain ? history.sessions.slice(0, -1) : history.sessions,
  );
}

/** The columns of a planned row the engine reads, wherever the row came from. */
export type PlannedRowTargets = {
  sets: number | null;
  repMin: number | null;
  repMax: number | null;
  targetDurationSeconds: number | null;
  progressionStrategy?: string | null | undefined;
  /** `planned_exercises.planned_sets`, validated here before anything reads it. */
  plannedSets?: unknown;
};

/**
 * What the engine is told about a planned row. Shared by Today's prescription
 * and the seeding, because the two agree only while they read the row the same
 * way: a uniform per-set target takes the place of the row's range.
 */
export function engineTargetsOf(
  row: PlannedRowTargets,
): Omit<PlannedTargets, "progressionConfig" | "trainingMaxKg" | "referenceMaxKg"> {
  const uniform = readPlannedSets(row.plannedSets)?.items[0];
  return {
    sets: row.sets,
    repMin: uniform?.reps ?? row.repMin,
    repMax: uniform?.reps ?? row.repMax,
    targetDurationSeconds: uniform?.durationSeconds ?? row.targetDurationSeconds,
    progressionStrategy: row.progressionStrategy ?? "manual",
  };
}

export type StartingLoad = {
  /** The engine's next target, in the unit it was asked for. */
  weight: number;
  source: RowHistorySource;
  /** How many matched sessions performed it. */
  sessions: number;
};

/**
 * The engine's next weight for a planned row and where its history came from,
 * or null when the row has no weight to start from.
 *
 * Null for every row whose answer would not be a real number: an exercise that
 * logs no load, a row on a rule that reads a maximum rather than the last
 * session (their reference is per-row configuration a new row does not have
 * yet), a row whose sets follow their own hand-written sequence, and a history
 * that leaves the engine with nothing to say.
 */
export function startingLoad(
  input: { row: PlannedRowTargets; facts: ExerciseFacts; unit: Unit },
  history: RowHistory | undefined,
): StartingLoad | null {
  if (!history) return null;
  if (
    !variantHasField(
      setVariantFor({ modality: input.facts.modality, assisted: input.facts.assisted }),
      "load",
    )
  )
    return null;

  const strategy = input.row.progressionStrategy ?? "manual";
  if (REFERENCE_MAX_STRATEGIES.some((value) => value === strategy)) return null;
  if (needsManualSetProgression(readPlannedSets(input.row.plannedSets))) return null;

  const prescription = prescribe({
    planned: engineTargetsOf(input.row),
    facts: input.facts,
    sessions: history.sessions,
    unit: input.unit,
  });
  const weight = prescription.weight;
  if (
    prescription.kind === "off" ||
    prescription.kind === "first" ||
    weight === undefined ||
    !(weight > 0)
  )
    return null;

  return {
    weight,
    source: history.source,
    sessions: namedSessionCount(history),
  };
}

/**
 * One seeded weight as the stored draft remembers it, so the review can say
 * where it came from. App-written only: a model's output never carries one.
 */
export type StartingLoadRecord = {
  dayOffset: number;
  exerciseId: string;
  loadKg: number;
  source: RowHistorySource;
  sessions: number;
};

/** The `planned_exercises.target_load_source` value a record is stored as. */
export function seededSourceOf(
  source: RowHistorySource,
): "seeded_same_day" | "seeded_any_day" {
  return source === "same_day" ? "seeded_same_day" : "seeded_any_day";
}

/** The record's key: a row is found by its day and exercise, never by an id it lacks yet. */
export const startingLoadKey = (dayOffset: number, exerciseId: string): string =>
  `${String(dayOffset)}:${exerciseId}`;
