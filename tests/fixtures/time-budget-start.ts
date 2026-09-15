import { eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import {
  selectTimeBudgetVariant,
  type TimeBudgetSelection,
  type TimeBudgetVariant,
} from "@/domain/workouts/time-budget-variant";
import { materializeSession } from "@/lib/workouts/materialize-session";
import type { OperationOf } from "@/lib/workouts/operations";
import {
  workoutSnapshotSchema,
  type SnapshotTodayPlanPayload,
  type WorkoutSnapshotPayload,
} from "@/lib/workouts/snapshot";
import { readPreparationFacts } from "@/lib/workouts/workout-preparation";
import { db } from "@/server/db/client";
import { exerciseMovementPatterns, movementPatterns } from "@/server/db/schema";
import { getWorkoutSnapshot } from "@/server/services/workout-snapshot";

/**
 * A workout the user asked to make shorter, built the way a device builds one.
 *
 * The server accepts a shortened start only when it re-derives the same
 * decision from its own rows plus the proof it signed, so a fixture that
 * assembled the frozen context by hand would be testing the fixture. Everything
 * here therefore goes the long way round: the real snapshot (proof included),
 * the real selector over the cached plan, the real materializer.
 *
 * The seeded day cannot be shortened as it stands — every unit in it is either
 * the day's first or a protected pattern — so `makeDeferrable` gives one
 * exercise a pattern the policy is allowed to set aside.
 */

/** A pattern slug outside the template's roles, so `bucketFor` reads "other". */
const DEFERRABLE_SLUG = "squat";

/** Re-ranks one exercise onto a pattern a time budget may defer. */
export async function makeDeferrable(exerciseId: string): Promise<void> {
  const [pattern] = await db
    .select({ id: movementPatterns.id })
    .from(movementPatterns)
    .where(eq(movementPatterns.slug, DEFERRABLE_SLUG));
  if (pattern === undefined)
    throw new Error(`the catalog has no "${DEFERRABLE_SLUG}" movement pattern`);

  await db
    .delete(exerciseMovementPatterns)
    .where(eq(exerciseMovementPatterns.exerciseId, exerciseId));
  await db
    .insert(exerciseMovementPatterns)
    .values({ exerciseId, movementPatternId: pattern.id, rank: 1 });
}

export type CachedToday = {
  snapshot: WorkoutSnapshotPayload;
  today: SnapshotTodayPlanPayload;
  proof: string;
};

/** Today's plan as the device caches it, with the proof the server signed. */
export async function cachedToday(userId: string, now: Date): Promise<CachedToday> {
  const snapshot = workoutSnapshotSchema.parse(await getWorkoutSnapshot(userId, now));
  const today = snapshot.todayPlan;
  if (!today) throw new Error("the snapshot carries no plan for today");
  if (!today.preparation) throw new Error("today's plan carries no preparation proof");
  return { snapshot, today, proof: today.preparation };
}

/** What the duration chooser computes on the device, from that cache alone. */
export function previewSelection(
  cached: CachedToday,
  budgetMinutes: number,
): TimeBudgetSelection {
  const facts = readPreparationFacts(cached.proof);
  if (!facts) throw new Error("the proof does not read back on the device");
  const bucket = new Map(facts.slots.map((slot) => [slot.id, slot.patternBucket]));
  const laterality = new Map(
    cached.snapshot.exerciseNames.map((name) => [name.id, name.laterality ?? null]),
  );

  return selectTimeBudgetVariant({
    slots: cached.today.plannedExercises.map((row) => ({
      id: row.id,
      position: row.position,
      groupId: row.groupId,
      groupPosition: row.groupPosition,
      laterality: laterality.get(row.exerciseId) ?? null,
      sets: row.sets,
      repMin: row.repMin,
      repMax: row.repMax,
      targetDurationSeconds: row.targetDurationSeconds,
      restSeconds: row.restSeconds,
      plannedSets: row.plannedSets ?? null,
      patternBucket: bucket.get(row.id) ?? null,
    })),
    groups: cached.today.groups,
    budgetMinutes,
  });
}

/** The whole day's estimate, so a budget can be chosen relative to it. */
export function wholeDayMinutes(cached: CachedToday): number {
  const selection = previewSelection(cached, 240);
  if (selection.status !== "full-fits")
    throw new Error(`the whole day does not fit four hours: ${selection.status}`);
  return selection.estimatedMinutes;
}

export type ShorterStart = {
  operation: OperationOf<"start_session">;
  selection: TimeBudgetVariant;
  budgetMinutes: number;
  cached: CachedToday;
};

/**
 * The start operation a device would queue for a budget under the day's own
 * estimate — one minute under it by default, which sets aside the trailing
 * unit and keeps everything in front of it.
 */
export async function shorterStart(input: {
  userId: string;
  now: Date;
  timezone?: string;
  budgetMinutes?: number;
}): Promise<ShorterStart> {
  const cached = await cachedToday(input.userId, input.now);
  const budgetMinutes = input.budgetMinutes ?? wholeDayMinutes(cached) - 1;
  const selection = previewSelection(cached, budgetMinutes);
  if (selection.status !== "variant")
    throw new Error(`expected a shorter version, got ${selection.status}`);

  const session = materializeSession(cached.today, {
    now: input.now,
    timezone: input.timezone ?? "America/Chicago",
    exerciseNames: cached.snapshot.exerciseNames,
    timeBudget: { selection, budgetMinutes, proof: cached.proof },
  });

  return {
    operation: {
      operationId: uuidv7(),
      kind: "start_session",
      entityId: session.sessionId,
      payload: session.payload,
    },
    selection,
    budgetMinutes,
    cached,
  };
}
