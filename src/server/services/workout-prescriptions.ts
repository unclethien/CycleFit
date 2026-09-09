import "server-only";
import { db, type TransactionRunner } from "@/server/db/client";
import {
  needsManualSetProgression,
  MANUAL_SET_SEQUENCE_REASON,
  readPlannedSets,
} from "@/domain/workouts/planned-set-prescription";

import { groupHistory, prescribe } from "@/domain/progression/from-cyclefit";
import type {
  Prescription,
  PrescriptionKind,
} from "@/domain/progression/next-prescription";
import type { Policy, Unit } from "@/domain/progression/policies";
import { entryUnitFor, type UnitSystem } from "@/lib/workouts/load-units";
import {
  findPlannedExerciseProgressionConfigs,
  type PlannedExerciseRow,
} from "@/server/repositories/cycles";
import { findExerciseProgressionFacts } from "@/server/repositories/exercises";
import {
  findBestEstimated1RMs,
  findPlannedTrainingMaxes,
} from "@/server/repositories/progression-references";
import { findExerciseHistory } from "@/server/repositories/sessions";

/**
 * The next target for each planned exercise, computed here and shipped in the
 * snapshot (docs/PROGRESSION_ENGINE.md).
 *
 * Computed server-side rather than on the device because the engine reads
 * several sessions and the snapshot deliberately carries one — the previous
 * performance the prefill shows. Shipping the history would make the snapshot
 * the replica PRODUCT_SPEC §14 says it is not; shipping the result is a few
 * numbers per exercise. Nothing is stored: the prescription is derived from
 * the log every time the snapshot is built, so a corrected set or a changed
 * strategy is reflected on the next refresh with no counter to drift.
 */

/**
 * How many finished sessions per exercise the engine is shown. The longest
 * look-back any policy has is its deload threshold (three misses) plus the
 * session that broke the run; eight leaves room for warm-up-only entries the
 * engine skips without shipping the whole log through the query.
 */
export const HISTORY_SESSIONS = 8;

/**
 * A prescription as the snapshot carries it. `weight` is a computed value in
 * the user's own unit — not a `numeric` column, so it travels as a number, and
 * the unit rides along so a cached prescription is never read in the wrong one
 * after a preference change.
 */
export type SnapshotPrescription = {
  policy: Policy;
  kind: PrescriptionKind;
  unit: Unit;
  weight: number | null;
  reps: number | null;
  sets: number | null;
  seconds: number | null;
  /** Template and arguments, rendered by `src/lib/progression/why-copy.ts`. */
  why: [string, ...(string | number)[]] | null;
};

/**
 * Prescriptions for a day's planned exercises, keyed by planned-exercise id.
 *
 * Every row gets one — an exercise on `manual` gets `kind: "off"` rather than
 * nothing, so the logger can tell "progression is off" from "this snapshot
 * predates prescriptions". Three queries for the whole day, not three per
 * exercise.
 */
export async function getPrescriptions(
  userId: string,
  planned: readonly PlannedExerciseRow[],
  unitSystem: UnitSystem,
  tx: TransactionRunner = db,
): Promise<Map<string, SnapshotPrescription>> {
  if (planned.length === 0) return new Map();

  const unit = entryUnitFor(unitSystem);
  const exerciseIds = [...new Set(planned.map((row) => row.exerciseId))];
  const history = await findExerciseHistory(userId, exerciseIds, HISTORY_SESSIONS, tx);
  const facts = await findExerciseProgressionFacts(exerciseIds, tx);
  const configs = await findPlannedExerciseProgressionConfigs(
    planned.map((row) => row.id),
    tx,
  );
  /*
   * A percentage rule takes its number from a recorded maximum rather than
   * from the last session, so the references travel with the plan row. Two
   * more queries for the whole day, on the same footing as the configs above.
   */
  const trainingMaxes = await findPlannedTrainingMaxes(
    planned.map((row) => row.id),
    tx,
  );
  const referenceMaxes = await findBestEstimated1RMs(userId, exerciseIds, tx);
  const sessions = groupHistory(history);

  const out = new Map<string, SnapshotPrescription>();
  for (const row of planned) {
    const fact = facts.get(row.exerciseId);
    // The foreign key makes a missing exercise impossible; if it ever happens,
    // no prescription beats a guessed one.
    if (!fact) continue;

    const setTargets = readPlannedSets(row.plannedSets);
    if (needsManualSetProgression(setTargets)) {
      out.set(row.id, {
        policy: "off",
        kind: "off",
        unit,
        weight: null,
        reps: null,
        sets: null,
        seconds: null,
        why: [MANUAL_SET_SEQUENCE_REASON],
      });
      continue;
    }
    const uniform = setTargets?.items[0];

    const prescription = prescribe({
      planned: {
        sets: row.sets,
        repMin: uniform?.reps ?? row.repMin,
        repMax: uniform?.reps ?? row.repMax,
        targetDurationSeconds: uniform?.durationSeconds ?? row.targetDurationSeconds,
        progressionStrategy: row.progressionStrategy,
        progressionConfig: configs.get(row.id),
        trainingMaxKg: trainingMaxes.get(row.id) ?? null,
        referenceMaxKg: referenceMaxes.get(row.exerciseId) ?? null,
      },
      facts: { modality: fact.modality, targetMuscleSlugs: fact.targetMuscleSlugs },
      sessions: sessions.get(row.exerciseId) ?? [],
      unit,
    });
    out.set(row.id, toSnapshotPrescription(prescription, unit));
  }
  return out;
}

function toSnapshotPrescription(
  prescription: Prescription,
  unit: Unit,
): SnapshotPrescription {
  return {
    policy: prescription.policy,
    kind: prescription.kind,
    unit,
    weight: prescription.weight ?? null,
    reps: prescription.reps ?? null,
    sets: prescription.sets ?? null,
    seconds: prescription.seconds ?? null,
    why: prescription.why ? [...prescription.why] : null,
  };
}
