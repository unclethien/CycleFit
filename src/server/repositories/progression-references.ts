import "server-only";
import { and, eq, inArray, max } from "drizzle-orm";

import { RECORD_FORMULA } from "@/domain/records/e1rm";
import { db, type TransactionRunner } from "@/server/db/client";
import { estimated1rms } from "@/server/db/schema/reviews";
import { plannedExercises } from "@/server/db/schema";
import { parseNumeric } from "@/lib/numeric";

/**
 * The two references a percentage rule works from, read where the engine
 * cannot read anything.
 *
 * The progression engine is pure: it is handed a maximum and a share of it and
 * returns a load. Both numbers live in the database — the best estimate the
 * app has ever calculated for the exercise, and the training max the plan
 * states — so they are fetched here, once per screen, and passed in.
 *
 * Kilograms throughout: `estimated_1rms.value_kg` and
 * `planned_exercises.training_max_kg` are both stored in the one unit the app
 * stores loads in, and the engine converts to the user's unit itself.
 */

/**
 * The best stored estimate per exercise, by the formula the records path
 * writes. Filtered to one formula rather than taking the maximum across all of
 * them: two formulas disagree by a few percent on the same set, and a
 * percentage taken of whichever ran highest would drift upward for no reason
 * the person did in the gym.
 */
export async function findBestEstimated1RMs(
  userId: string,
  exerciseIds: readonly string[],
  tx: TransactionRunner = db,
): Promise<Map<string, number>> {
  if (exerciseIds.length === 0) return new Map();

  const rows = await tx
    .select({
      exerciseId: estimated1rms.exerciseId,
      valueKg: max(estimated1rms.valueKg),
    })
    .from(estimated1rms)
    .where(
      and(
        eq(estimated1rms.userId, userId),
        eq(estimated1rms.formula, RECORD_FORMULA),
        inArray(estimated1rms.exerciseId, [...exerciseIds]),
      ),
    )
    .groupBy(estimated1rms.exerciseId);

  const out = new Map<string, number>();
  for (const row of rows) {
    const value = numeric(row.valueKg);
    if (value !== null) out.set(row.exerciseId, value);
  }
  return out;
}

/**
 * `training_max_kg` for a set of planned exercises, keyed by planned-exercise
 * id. Kept out of `PlannedExerciseRow` for the same reason the progression
 * config is: the device never needs it, the server consumes it.
 */
export async function findPlannedTrainingMaxes(
  ids: readonly string[],
  tx: TransactionRunner = db,
): Promise<Map<string, number>> {
  if (ids.length === 0) return new Map();

  const rows = await tx
    .select({
      id: plannedExercises.id,
      trainingMaxKg: plannedExercises.trainingMaxKg,
    })
    .from(plannedExercises)
    .where(inArray(plannedExercises.id, [...ids]));

  const out = new Map<string, number>();
  for (const row of rows) {
    const value = numeric(row.trainingMaxKg);
    if (value !== null) out.set(row.id, value);
  }
  return out;
}

/** `numeric` columns arrive as strings; a malformed one is no reference at all. */
function numeric(value: string | null): number | null {
  const parsed = parseNumeric(value);
  return parsed !== null && parsed > 0 ? parsed : null;
}
