import "server-only";

import type { PlanDraftDay } from "@/domain/planning/contract";
import {
  historySinceOf,
  seededSourceOf,
  startingLoad,
  startingLoadKey,
  type PlannedRowTargets,
  type RowHistory,
  type StartingLoadRecord,
} from "@/domain/progression/starting-load";
import type { CyclePlan } from "@/lib/cycles/plan-input";
import { entryUnitFor, toKilograms, type UnitSystem } from "@/lib/workouts/load-units";
import { db, type TransactionRunner } from "@/server/db/client";
import { findExerciseProgressionFacts } from "@/server/repositories/exercises";
import { findRowHistory } from "@/server/repositories/session-reads";
import { HISTORY_SESSIONS } from "@/server/services/workout-prescriptions";

/**
 * Gives a new plan's exercises the weight the user would be prescribed for them
 * today (docs/PROGRESSION_ENGINE.md).
 *
 * A model never writes a load; this runs after the planner's draft has passed
 * the gates and fills in the rows that have none, from the same history
 * function and the same engine Today's prescription uses. The seed is therefore
 * the number the logger shows on the day, not a second estimate that drifts from
 * it. A row with a load already is never touched, a row whose exercise has no
 * load to log is never given one, and a row on a rule that reads a maximum is
 * left for the first session to calibrate.
 */

/** What a day's rows must state for the engine to read them, wherever they came from. */
export type SeedableDay = {
  dayOffset: number;
  name: string | null;
  isRest: boolean;
  exercises: readonly (PlannedRowTargets & {
    exerciseId: string;
    targetLoadKg?: number | null | undefined;
  })[];
};

/** The largest load `planned_exercises.target_load_kg` holds, `numeric(6,2)`. */
const MAX_SEEDED_LOAD_KG = 9999.99;

/**
 * The seeds for every empty-load row of `days`, one history query per distinct
 * day name. Rest days and rows that already carry a load are skipped; so is
 * everything `startingLoad` declines.
 */
export async function seedStartingLoads(
  userId: string,
  days: readonly SeedableDay[],
  options: { unitSystem: UnitSystem; now: Date },
  tx: TransactionRunner = db,
): Promise<StartingLoadRecord[]> {
  const unit = entryUnitFor(options.unitSystem);
  // A seed is found again by its day and exercise, so an exercise that sits twice
  // on one day (a straight set and a back-off, say) cannot be told apart and is left.
  const empty = days.flatMap((day) =>
    day.isRest
      ? []
      : day.exercises.flatMap((row) =>
          row.targetLoadKg == null &&
          day.exercises.filter((other) => other.exerciseId === row.exerciseId)
            .length === 1
            ? [{ day, row }]
            : [],
        ),
  );
  if (empty.length === 0) return [];

  const facts = await findExerciseProgressionFacts(
    [...new Set(empty.map(({ row }) => row.exerciseId))],
    userId,
    tx,
  );

  const idsByName = new Map<string, { name: string | null; ids: Set<string> }>();
  for (const { day, row } of empty) {
    const key = nameKey(day.name);
    const group = idsByName.get(key) ?? { name: day.name, ids: new Set<string>() };
    group.ids.add(row.exerciseId);
    idsByName.set(key, group);
  }
  const window = {
    since: historySinceOf(options.now),
    sessionsPerExercise: HISTORY_SESSIONS,
  };
  const historyByName = new Map<string, Map<string, RowHistory>>();
  for (const [key, group] of idsByName) {
    historyByName.set(
      key,
      await findRowHistory(userId, group.name, [...group.ids], window, tx),
    );
  }

  const records = new Map<string, StartingLoadRecord>();
  for (const { day, row } of empty) {
    const key = startingLoadKey(day.dayOffset, row.exerciseId);
    const fact = facts.get(row.exerciseId);
    if (fact === undefined || records.has(key)) continue;

    const found = startingLoad(
      {
        row,
        facts: {
          modality: fact.modality,
          assisted: fact.assisted,
          targetMuscleSlugs: fact.targetMuscleSlugs,
        },
        unit,
      },
      historyByName.get(nameKey(day.name))?.get(row.exerciseId),
    );
    if (found === null) continue;

    const loadKg = toKilograms(found.weight, unit);
    if (!(loadKg > 0) || loadKg > MAX_SEEDED_LOAD_KG) continue;
    records.set(key, {
      dayOffset: day.dayOffset,
      exerciseId: row.exerciseId,
      loadKg,
      source: found.source,
      sessions: found.sessions,
    });
  }
  return [...records.values()];
}

const nameKey = (name: string | null): string => name?.trim().toLowerCase() ?? "";

/** A draft's days with the seeded weights filled in; every other row as it was. */
export function withDraftLoads(
  days: readonly PlanDraftDay[],
  loads: readonly StartingLoadRecord[],
): PlanDraftDay[] {
  const byKey = new Map(
    loads.map((load) => [startingLoadKey(load.dayOffset, load.exerciseId), load]),
  );
  return days.map((day) => ({
    ...day,
    exercises: day.exercises.map((exercise) => {
      const load = byKey.get(startingLoadKey(day.dayOffset, exercise.exerciseId));
      return load !== undefined && exercise.targetLoadKg == null
        ? { ...exercise, targetLoadKg: load.loadKg }
        : exercise;
    }),
  }));
}

/** A stored plan's days with the seeded weights and their sources filled in. */
export function withPlanLoads(
  days: CyclePlan["days"],
  loads: readonly StartingLoadRecord[],
): CyclePlan["days"] {
  const byKey = new Map(
    loads.map((load) => [startingLoadKey(load.dayOffset, load.exerciseId), load]),
  );
  return days.map((day) => ({
    ...day,
    exercises: day.exercises.map((exercise) => {
      const load = byKey.get(startingLoadKey(day.dayOffset, exercise.exerciseId));
      return load !== undefined && exercise.targetLoadKg == null
        ? {
            ...exercise,
            targetLoadKg: load.loadKg,
            targetLoadSource: seededSourceOf(load.source),
          }
        : exercise;
    }),
  }));
}
