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
import { exercises } from "@/server/db/schema/exercises";

/** Calendar arithmetic independent of the device or server timezone. */
export function plannedDate(startsOn: string, dayOffset: number): string {
  const date = new Date(`${startsOn}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + dayOffset);
  return date.toISOString().slice(0, 10);
}

/** Owner-scoped immutable plans that were actually active, never unapproved drafts. */
export async function findActiveCycleRevisions(
  tx: TransactionRunner,
  userId: string,
  cycleId: string,
): Promise<CycleRevisionSnapshot[]> {
  const rows = await tx
    .select({ snapshot: cycleRevisions.snapshot })
    .from(cycleRevisions)
    .innerJoin(trainingCycles, eq(trainingCycles.id, cycleRevisions.cycleId))
    .where(
      and(
        eq(trainingCycles.id, cycleId),
        eq(trainingCycles.userId, userId),
        sql`${cycleRevisions.snapshot}->'cycle'->>'status' = 'active'`,
      ),
    )
    .orderBy(asc(cycleRevisions.revision));
  return rows
    .map((row) => row.snapshot)
    .filter(
      (snapshot) =>
        snapshot.version === 1 &&
        snapshot.cycle.id === cycleId &&
        snapshot.cycle.userId === userId,
    );
}

/** Draft edits precede the first active snapshot; migrated active plans start at zero. */
export async function activeBaselineRevision(
  tx: TransactionRunner,
  userId: string,
  cycleId: string,
): Promise<number> {
  const snapshots = await findActiveCycleRevisions(tx, userId, cycleId);
  return snapshots[0]?.cycle.revision ?? 0;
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
  const groups =
    ids.length === 0
      ? []
      : await tx
          .select()
          .from(exerciseGroups)
          .where(inArray(exerciseGroups.workoutDayId, ids))
          .orderBy(
            asc(exerciseGroups.workoutDayId),
            asc(exerciseGroups.position),
            asc(exerciseGroups.id),
          );
  const planned =
    ids.length === 0
      ? []
      : await tx
          .select()
          .from(plannedExercises)
          .where(inArray(plannedExercises.workoutDayId, ids))
          .orderBy(
            asc(plannedExercises.workoutDayId),
            asc(plannedExercises.position),
            asc(plannedExercises.id),
          );
  const exerciseIds = [...new Set(planned.map((row) => row.exerciseId))].sort();
  const exerciseMetadata =
    exerciseIds.length === 0
      ? []
      : await tx
          .select({
            id: exercises.id,
            name: exercises.name,
            slug: exercises.slug,
            modality: exercises.modality,
            laterality: exercises.laterality,
          })
          .from(exercises)
          .where(inArray(exercises.id, exerciseIds))
          .orderBy(asc(exercises.id))
          .for("share");
  const snapshot: CycleRevisionSnapshot = {
    version: 1,
    exerciseMetadata,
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
