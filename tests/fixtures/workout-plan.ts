import { eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { db } from "@/server/db/client";
import {
  aiRuns,
  bodyweightEntries,
  clientOperations,
  dailyCheckins,
  exerciseGroups,
  exercises,
  exerciseLogs,
  movementRestrictions,
  planDrafts,
  plannedExercises,
  setLogs,
  trainingCycles,
  userEquipment,
  workoutDays,
  workoutSessions,
} from "@/server/db/schema";
import type { ExerciseTargetSnapshot } from "@/domain/workouts/exercise-target-snapshot";
import { sidesFor } from "@/lib/workouts/modality";
import { resolveDisplayedTargets } from "@/lib/workouts/set-entry";
import type { SeededCatalog } from "./exercise-catalog";
import { addDays } from "./local-dates";

/** `YYYY-MM-DD` plus a whole number of days, in UTC so no zone can shift it. */
export { addDays };

/**
 * A deterministic fourteen-day cycle for the workout suites.
 *
 * Built from an explicit spec the same way the exercise catalog is, so every
 * expected count and every "which exercise is on today" assertion can be
 * derived in JavaScript and cross-checked against what SQL returns, rather than
 * being a literal a broken query could be tuned to match.
 */

/** Cycle length is fixed at fourteen days (DATA_MODEL.md `ends_on`). */
export const CYCLE_DAYS = 14;

/** Day offsets that carry work; every other offset is a rest day. */
export const TRAINING_DAY_OFFSETS = [0, 2, 4, 7, 9, 11] as const;

/** Planned exercises per training day. */
export const EXERCISES_PER_DAY = 3;

export type SeededPlan = {
  cycleId: string;
  /** Workout-day id by day offset, 0-13. */
  dayIdByOffset: string[];
  /** Planned exercises of every training day, in position order. */
  planned: SeededPlannedExercise[];
};

export type SeededPlannedExercise = {
  id: string;
  dayOffset: number;
  workoutDayId: string;
  exerciseId: string;
  modality: string;
  laterality: string | null;
  position: number;
  sets: number;
  repMin: number | null;
  repMax: number | null;
};

/**
 * Deletes every table the workout suites write.
 *
 * Explicit order rather than leaning on cascade, so a future foreign-key change
 * surfaces as a failing delete instead of leftovers that quietly change the
 * next test's answer — the same reasoning as the catalog fixture.
 */
export async function resetWorkouts(): Promise<void> {
  await db.delete(setLogs);
  await db.delete(exerciseLogs);
  await db.delete(workoutSessions);
  await db.delete(plannedExercises);
  await db.delete(exerciseGroups);
  await db.delete(workoutDays);
  await db.delete(trainingCycles);
  await db.delete(planDrafts);
  await db.delete(aiRuns);
  await db.delete(clientOperations);
  await db.delete(dailyCheckins);
  await db.delete(bodyweightEntries);
  await db.delete(userEquipment);
  await db.delete(movementRestrictions);
}

/**
 * A finished fortnight with no days, long before `before`.
 *
 * A user with a completed cycle is past their first one, so the next cycle
 * they generate is the ordinary fourteen days whatever weekday it starts on.
 * Suites that follow a fortnight with a fortnight seed this before generating,
 * rather than depending on the weekday the run falls on.
 */
export async function seedEarlierCompletedCycle(
  userId: string,
  before: string,
): Promise<void> {
  const startsOn = addDays(before, -10 * 7);
  await db.insert(trainingCycles).values({
    id: uuidv7(),
    userId,
    status: "completed",
    startsOn,
    endsOn: addDays(startsOn, CYCLE_DAYS - 1),
    goal: "Earlier fixture cycle",
    source: "manual",
  });
}

/**
 * Seeds one cycle, its fourteen days and their planned exercises.
 *
 * `status` defaults to `active` because that is what the snapshot read and the
 * session appliers look for; the constraint suite passes something else on
 * purpose.
 */
export async function seedPlan(input: {
  userId: string;
  catalog: SeededCatalog;
  status?: "draft" | "active" | "completed" | "archived";
  startsOn?: string;
  /** Fourteen, or a first cycle's 11-17; the training offsets past it are dropped. */
  dayCount?: number;
  /** The offsets that train; `TRAINING_DAY_OFFSETS` when absent. */
  trainingOffsets?: readonly number[];
}): Promise<SeededPlan> {
  const cycleId = uuidv7();
  const startsOn = input.startsOn ?? "2026-08-24";
  const dayCount = input.dayCount ?? CYCLE_DAYS;
  const trainingOffsets: readonly number[] =
    input.trainingOffsets ?? TRAINING_DAY_OFFSETS;

  await db.insert(trainingCycles).values({
    id: cycleId,
    userId: input.userId,
    status: input.status ?? "active",
    startsOn,
    endsOn: addDays(startsOn, dayCount - 1),
    goal: "Fixture cycle",
    source: "manual",
  });

  const dayIdByOffset: string[] = [];
  const planned: SeededPlannedExercise[] = [];

  for (let offset = 0; offset < dayCount; offset += 1) {
    const isTrainingDay = trainingOffsets.includes(offset);
    const workoutDayId = uuidv7();
    dayIdByOffset.push(workoutDayId);

    await db.insert(workoutDays).values({
      id: workoutDayId,
      cycleId,
      dayOffset: offset,
      name: isTrainingDay ? `Training day ${offset}` : `Rest day ${offset}`,
      isRest: !isTrainingDay,
      estimatedMinutes: isTrainingDay ? 60 : null,
    });

    if (!isTrainingDay) continue;

    const trainingIndex = trainingOffsets.indexOf(offset);

    for (let position = 0; position < EXERCISES_PER_DAY; position += 1) {
      // Walks the catalog so no two planned exercises in the cycle share an
      // exercise; previous-performance assertions depend on that.
      const catalogIndex = trainingIndex * EXERCISES_PER_DAY + position;
      const exerciseId = input.catalog.idByIndex[catalogIndex];
      const spec = input.catalog.specByIndex[catalogIndex];
      if (exerciseId === undefined || spec === undefined) {
        throw new Error(`Catalog has no exercise at index ${catalogIndex}`);
      }

      const row: SeededPlannedExercise = {
        id: uuidv7(),
        dayOffset: offset,
        workoutDayId,
        exerciseId,
        modality: spec.modality,
        laterality: spec.laterality,
        position,
        sets: 3,
        repMin: spec.modality === "isometric" ? null : 8,
        repMax: spec.modality === "isometric" ? null : 12,
      };

      await db.insert(plannedExercises).values({
        id: row.id,
        workoutDayId,
        exerciseId,
        position,
        sets: row.sets,
        repMin: row.repMin,
        repMax: row.repMax,
        targetLoadKg: spec.modality === "strength" ? "60.00" : null,
        targetDurationSeconds: spec.modality === "isometric" ? 60 : null,
        restSeconds: 120,
        progressionStrategy: "double_progression",
        sourceType: "established",
      });

      planned.push(row);
    }
  }

  return { cycleId, dayIdByOffset, planned };
}

/** Planned exercises of one training day, in position order. */
export function plannedForDay(
  plan: SeededPlan,
  dayOffset: number,
): SeededPlannedExercise[] {
  return plan.planned
    .filter((row) => row.dayOffset === dayOffset)
    .sort((a, b) => a.position - b.position);
}

/**
 * Materializes a training day into a `start_session` payload.
 *
 * This is what the client does on the phone (OFFLINE_SYNC.md §2 — the whole
 * tree is minted on-device from the snapshot), reproduced here so the server
 * tests exercise the shape a real drain will actually deliver.
 */
export function buildStartSession(input: {
  plan: SeededPlan;
  dayOffset: number;
  operationId?: string;
  sessionId?: string;
  startedAt?: string;
  /** A deliberate second session of a day already finished, as Start another sends. */
  repeat?: boolean;
}): {
  operationId: string;
  kind: "start_session";
  entityId: string;
  payload: {
    cycleId: string;
    workoutDayId: string;
    startedAt: string;
    timezone: string;
    repeat?: true;
    exerciseLogs: {
      id: string;
      plannedExerciseId: string;
      exerciseId: string;
      position: number;
      setLogs: {
        id: string;
        setNumber: number;
        side?: "both" | "left" | "right";
      }[];
    }[];
  };
} {
  const workoutDayId = input.plan.dayIdByOffset[input.dayOffset];
  if (workoutDayId === undefined) {
    throw new Error(`Plan has no day at offset ${input.dayOffset}`);
  }

  return {
    operationId: input.operationId ?? uuidv7(),
    kind: "start_session",
    entityId: input.sessionId ?? uuidv7(),
    payload: {
      cycleId: input.plan.cycleId,
      workoutDayId,
      startedAt: input.startedAt ?? "2026-08-25T17:00:00Z",
      timezone: "America/Chicago",
      ...(input.repeat ? { repeat: true as const } : {}),
      exerciseLogs: plannedForDay(input.plan, input.dayOffset).map((planned) => ({
        id: uuidv7(),
        plannedExerciseId: planned.id,
        exerciseId: planned.exerciseId,
        position: planned.position,
        setLogs: Array.from({ length: planned.sets }, (_unused, index) =>
          sidesFor(planned.laterality).map((side) => ({
            id: uuidv7(),
            setNumber: index + 1,
            ...(side === "both" ? {} : { side }),
          })),
        ).flat(),
      })),
    },
  };
}

/**
 * What a workout outside the plan records for one exercise: the exercise's own
 * modality and a target row per set with no value and no source. Read from the
 * database, so it matches the exercise the way the client's pick does.
 */
export async function valueLessTargetFor(log: {
  exerciseId: string;
  setLogs: { setNumber: number; side?: "both" | "left" | "right" | undefined }[];
}): Promise<ExerciseTargetSnapshot> {
  const [row] = await db
    .select({ modality: exercises.modality })
    .from(exercises)
    .where(eq(exercises.id, log.exerciseId))
    .limit(1);
  if (!row) throw new Error(`No exercise ${log.exerciseId}`);

  return {
    version: 1,
    exerciseId: log.exerciseId,
    plannedExerciseId: null,
    modality: row.modality,
    manual: false,
    reason: null,
    previousSessionId: null,
    displayPrescription: null,
    sets: log.setLogs.map((set) =>
      resolveDisplayedTargets({
        planned: null,
        setNumber: set.setNumber,
        side: set.side ?? "both",
        isWarmup: false,
      }),
    ),
  };
}
