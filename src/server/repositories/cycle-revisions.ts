import "server-only";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import type { TransactionRunner } from "@/server/db/client";
import {
  cycleRevisions,
  type CycleRevisionSnapshot,
} from "@/server/db/schema/cycle-revisions";
import {
  trainingCycles,
  workoutDays,
  exerciseGroups,
  plannedExercises,
} from "@/server/db/schema/workouts";

/** Calendar arithmetic independent of the device or server timezone. */
export function plannedDate(startsOn: string, dayOffset: number): string {
  const date = new Date(`${startsOn}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + dayOffset);
  return date.toISOString().slice(0, 10);
}

/** Append only, under the same owned cycle lock used by edits and session start. */
export async function captureCycleRevision(
  tx: TransactionRunner,
  userId: string,
  cycleId: string,
): Promise<void> {
  const [cycle] = await tx
    .select()
    .from(trainingCycles)
    .where(and(eq(trainingCycles.id, cycleId), eq(trainingCycles.userId, userId)))
    .for("update")
    .limit(1);
  if (!cycle) throw new Error("That training cycle does not exist.");
  const [existing] = await tx
    .select({ revision: cycleRevisions.revision })
    .from(cycleRevisions)
    .where(
      and(
        eq(cycleRevisions.cycleId, cycleId),
        eq(cycleRevisions.revision, cycle.revision),
      ),
    )
    .limit(1);
  if (existing) return;

  const days = await tx
    .select()
    .from(workoutDays)
    .where(eq(workoutDays.cycleId, cycleId))
    .orderBy(asc(workoutDays.dayOffset), asc(workoutDays.id));
  const ids = days.map((day) => day.id);
  const [groups, planned] =
    ids.length === 0
      ? [[], []]
      : await Promise.all([
          tx
            .select()
            .from(exerciseGroups)
            .where(inArray(exerciseGroups.workoutDayId, ids))
            .orderBy(
              asc(exerciseGroups.workoutDayId),
              asc(exerciseGroups.position),
              asc(exerciseGroups.id),
            ),
          tx
            .select()
            .from(plannedExercises)
            .where(inArray(plannedExercises.workoutDayId, ids))
            .orderBy(
              asc(plannedExercises.workoutDayId),
              asc(plannedExercises.position),
              asc(plannedExercises.id),
            ),
        ]);
  const snapshot: CycleRevisionSnapshot = {
    version: 1,
    cycle: {
      ...cycle,
      createdAt: cycle.createdAt.toISOString(),
      approvedAt: cycle.approvedAt?.toISOString() ?? null,
    },
    days: days.map((day) => ({
      ...day,
      plannedFor: plannedDate(cycle.startsOn, day.dayOffset),
    })),
    groups,
    plannedExercises: planned,
  };
  await tx
    .insert(cycleRevisions)
    .values({ cycleId, revision: cycle.revision, snapshot });
}

/** Call after the mutation, in the transaction that captured the prior revision. */
export async function advanceCycleRevision(
  tx: TransactionRunner,
  userId: string,
  cycleId: string,
): Promise<void> {
  const [cycle] = await tx
    .update(trainingCycles)
    .set({ revision: sql`${trainingCycles.revision} + 1` })
    .where(and(eq(trainingCycles.id, cycleId), eq(trainingCycles.userId, userId)))
    .returning({ id: trainingCycles.id });
  if (!cycle) throw new Error("That training cycle does not exist.");
  await captureCycleRevision(tx, userId, cycleId);
}
