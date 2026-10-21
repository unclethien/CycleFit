import "server-only";
import { db, type TransactionRunner } from "@/server/db/client";
import {
  needsManualSetProgression,
  MANUAL_SET_SEQUENCE_REASON,
  readPlannedSets,
} from "@/domain/workouts/planned-set-prescription";

import {
  PAIN_HOLD_WHY,
  chosenWeightBeatsPainHold,
  groupHistory,
  isPainHold,
  prescribe,
  type HistorySession,
} from "@/domain/progression/from-cyclefit";
import { inCyclePrescription } from "@/domain/progression/in-cycle";
import type {
  Prescription,
  PrescriptionKind,
} from "@/domain/progression/next-prescription";
import type { Policy, Unit } from "@/domain/progression/policies";
import { REFERENCE_MAX_STRATEGIES } from "@/domain/progression/strategy-map";
import {
  engineTargetsOf,
  historySinceOf,
  namedSessionCount,
} from "@/domain/progression/starting-load";
import { startingLoadCopy, withStartingLoadSource } from "@/lib/progression/why-copy";
import {
  entryUnitFor,
  fromKilograms,
  type UnitSystem,
} from "@/lib/workouts/load-units";
import {
  findPlannedExerciseProgressionConfigs,
  type PlannedExerciseRow,
} from "@/server/repositories/cycles";
import {
  findExerciseNamesByIds,
  findExerciseProgressionFacts,
} from "@/server/repositories/exercises";
import {
  findBestEstimated1RMs,
  findPlannedTrainingMaxes,
} from "@/server/repositories/progression-references";
import {
  findExerciseHistory,
  findRowHistory,
} from "@/server/repositories/session-reads";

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
 *
 * History is the day's own: the sessions on a day of the same name as this one
 * first, any day's after that, and nothing older than the seeding cutoff
 * (`SEED_HISTORY_MAX_AGE_DAYS`), measured from `now`. The seeding of a new plan
 * reads the same history through the same function, so the load a plan was
 * created with is the load Today prescribes.
 *
 * A row with a target the user or Kai set (`target_load_source`) keeps that
 * target as its prescription. A pain flag from last time makes the engine's hold
 * a ceiling on it: the hold never rises above what the lifter was shown, and a
 * choice below it is no reason to raise it, so the lower of the two is the
 * target (and says pain, not "your own target"). A hold that names no weight
 * has nothing to be compared with, so the choice stands.
 */
export async function getPrescriptions(
  userId: string,
  planned: readonly PlannedExerciseRow[],
  unitSystem: UnitSystem,
  context: { dayName: string | null; now: Date },
  tx: TransactionRunner = db,
): Promise<Map<string, SnapshotPrescription>> {
  if (planned.length === 0) return new Map();

  const unit = entryUnitFor(unitSystem);
  const exerciseIds = [...new Set(planned.map((row) => row.exerciseId))];
  const histories = await findRowHistory(
    userId,
    context.dayName,
    exerciseIds,
    { since: historySinceOf(context.now), sessionsPerExercise: HISTORY_SESSIONS },
    tx,
  );
  /*
   * A rule that reads a maximum keeps the history it always had: every day's
   * last eight sessions, however old. Its wave week and its misses count the
   * sessions it is handed, so narrowing them to a day name or a cutoff would
   * move its prescription for no reason the lifter gave.
   */
  const readsMaximum = (row: PlannedExerciseRow): boolean =>
    REFERENCE_MAX_STRATEGIES.some((strategy) => strategy === row.progressionStrategy);
  const maximumIds = [
    ...new Set(planned.filter(readsMaximum).map((row) => row.exerciseId)),
  ];
  const wholeHistories =
    maximumIds.length === 0
      ? new Map<string, HistorySession[]>()
      : groupHistory(
          await findExerciseHistory(userId, maximumIds, HISTORY_SESSIONS, tx),
        );
  const facts = await findExerciseProgressionFacts(exerciseIds, userId, tx);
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
  /*
   * Only a seeded row that fell back to another day's sessions names its
   * exercise ("your recent Row sessions"); the common case needs no lookup.
   */
  const namedExerciseIds = [
    ...new Set(
      planned.flatMap((row) =>
        isSeeded(row) && histories.get(row.exerciseId)?.source === "any_day"
          ? [row.exerciseId]
          : [],
      ),
    ),
  ];
  const exerciseNames = new Map(
    (await findExerciseNamesByIds(namedExerciseIds, userId, tx)).map((row) => [
      row.id,
      row.name,
    ]),
  );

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

    const history = readsMaximum(row) ? undefined : histories.get(row.exerciseId);
    const sessions = readsMaximum(row)
      ? (wholeHistories.get(row.exerciseId) ?? [])
      : (history?.sessions ?? []);
    const prescription = prescribe({
      planned: {
        ...engineTargetsOf(row),
        progressionConfig: configs.get(row.id),
        trainingMaxKg: trainingMaxes.get(row.id) ?? null,
        referenceMaxKg: referenceMaxes.get(row.exerciseId) ?? null,
      },
      facts: {
        modality: fact.modality,
        assisted: fact.assisted,
        targetMuscleSlugs: fact.targetMuscleSlugs,
      },
      sessions,
      unit,
    });

    const explicit = fact.assisted
      ? null
      : explicitPrescription(row, prescription, unit);
    if (explicit !== null) {
      out.set(row.id, explicit);
      continue;
    }
    const snapshot = toSnapshotPrescription(inCyclePrescription(prescription), unit);
    out.set(
      row.id,
      isSeeded(row) && history !== undefined
        ? {
            ...snapshot,
            why: withStartingLoadSource(
              snapshot.why,
              startingLoadCopy(
                {
                  kind: history.source,
                  sessions: namedSessionCount(history),
                },
                {
                  dayName: context.dayName ?? "",
                  exerciseName: exerciseNames.get(row.exerciseId) ?? "",
                },
              ),
            ),
          }
        : snapshot,
    );
  }
  return out;
}

const isSeeded = (row: Pick<PlannedExerciseRow, "targetLoadSource">): boolean =>
  row.targetLoadSource === "seeded_same_day" ||
  row.targetLoadSource === "seeded_any_day";

/**
 * The prescription for a row whose load the user or Kai chose: a hold at that
 * load, saying whose it is. Null when the row has no such load, and when last
 * time's pain flag has the engine holding the target at a weight no higher than
 * it. Under that flag the chosen load stands when it is the lower, or when the
 * hold names no weight, and the why is the pain hold's.
 *
 * Never for an assisted exercise (the caller skips it): its sets record
 * assistance, so a load target left on the row is carried but inert and no
 * prescription may name it.
 *
 * A hold rather than a new kind of prescription, because a cached client
 * snapshot validates the kind against a closed list; reps, sets and seconds stay
 * with the plan row, which is where the logger already reads them from.
 */
function explicitPrescription(
  row: PlannedExerciseRow,
  engine: Prescription,
  unit: Unit,
): SnapshotPrescription | null {
  if (row.targetLoadSource !== "user" && row.targetLoadSource !== "coach") return null;
  if (row.targetLoadKg === null) return null;

  const weight = fromKilograms(Number(row.targetLoadKg), unit);
  if (!Number.isFinite(weight) || weight <= 0) return null;
  const pain = isPainHold(engine);
  if (pain && !chosenWeightBeatsPainHold(engine.weight, weight)) return null;
  return {
    policy: engine.policy,
    kind: "hold",
    unit,
    weight,
    reps: null,
    sets: null,
    seconds: null,
    why: [
      pain
        ? PAIN_HOLD_WHY
        : row.targetLoadSource === "user"
          ? OWN_TARGET_WHY
          : COACH_TARGET_WHY,
    ],
  };
}

const OWN_TARGET_WHY = "Your own target";
const COACH_TARGET_WHY = "Kai set this at your request";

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
