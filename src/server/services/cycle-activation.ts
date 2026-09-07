import "server-only";
import { and, asc, eq, inArray } from "drizzle-orm";

import { revalidateStoredCycle } from "@/domain/planning/validate-first-cycle";
import { cyclePlanSchema } from "@/lib/cycles/plan-input";
import { db } from "@/server/db/client";
import { isUniqueViolation } from "@/server/db/errors";
import {
  exerciseGroups,
  exercises,
  plannedExercises,
  trainingCycles,
  workoutDays,
} from "@/server/db/schema";
import { markDecided } from "@/server/repositories/plan-drafts";
import {
  captureCycleRevision,
  advanceCycleRevision,
} from "@/server/repositories/cycle-revisions";
import { loadPlanningContext } from "@/server/services/planning-context";
import { validatePlannedTargets } from "@/server/services/workout-domain-validation";

/**
 * Making a cycle live.
 *
 * The one-active-cycle rule is a partial unique index on `training_cycles`
 * (`status = 'active'`), not an application check, because an application check
 * races under READ COMMITTED — two activations arriving together would both
 * read "no active cycle" and both write one. So the index is allowed to be the
 * arbiter and its violation is translated here, rather than being pre-empted by
 * a read that cannot be trusted.
 */

export type ActivationOutcome =
  | { ok: true; activatedAt: Date }
  | {
      ok: false;
      reason: "not_found" | "not_draft" | "invalid" | "already_active";
    };

export async function activateCycle(
  userId: string,
  cycleId: string,
): Promise<ActivationOutcome> {
  const activatedAt = new Date();

  try {
    return await db.transaction(async (tx) => {
      const [cycle] = await tx
        .select({
          id: trainingCycles.id,
          status: trainingCycles.status,
          startsOn: trainingCycles.startsOn,
          goal: trainingCycles.goal,
          planDraftId: trainingCycles.planDraftId,
        })
        .from(trainingCycles)
        .where(and(eq(trainingCycles.id, cycleId), eq(trainingCycles.userId, userId)))
        .for("update")
        .limit(1);

      if (!cycle) return { ok: false, reason: "not_found" } as const;
      if (cycle.status !== "draft") return { ok: false, reason: "not_draft" } as const;

      const days = await tx
        .select({
          id: workoutDays.id,
          dayOffset: workoutDays.dayOffset,
          name: workoutDays.name,
          isRest: workoutDays.isRest,
          estimatedMinutes: workoutDays.estimatedMinutes,
          notes: workoutDays.notes,
        })
        .from(workoutDays)
        .where(eq(workoutDays.cycleId, cycleId))
        .orderBy(asc(workoutDays.dayOffset), asc(workoutDays.id));

      const dayIds = days.map((day) => day.id);
      const [groups, planned] =
        dayIds.length === 0
          ? [[], []]
          : await Promise.all([
              tx
                .select({
                  id: exerciseGroups.id,
                  workoutDayId: exerciseGroups.workoutDayId,
                  kind: exerciseGroups.kind,
                  label: exerciseGroups.label,
                  rounds: exerciseGroups.rounds,
                  restSecondsAfter: exerciseGroups.restSecondsAfter,
                  position: exerciseGroups.position,
                })
                .from(exerciseGroups)
                .where(inArray(exerciseGroups.workoutDayId, dayIds))
                .orderBy(asc(exerciseGroups.position), asc(exerciseGroups.id)),
              tx
                .select({
                  id: plannedExercises.id,
                  workoutDayId: plannedExercises.workoutDayId,
                  exerciseId: plannedExercises.exerciseId,
                  groupId: plannedExercises.groupId,
                  position: plannedExercises.position,
                  groupPosition: plannedExercises.groupPosition,
                  sets: plannedExercises.sets,
                  plannedSets: plannedExercises.plannedSets,
                  repMin: plannedExercises.repMin,
                  repMax: plannedExercises.repMax,
                  targetLoadKg: plannedExercises.targetLoadKg,
                  targetAssistedLoadKg: plannedExercises.targetAssistedLoadKg,
                  targetRir: plannedExercises.targetRir,
                  targetRpe: plannedExercises.targetRpe,
                  targetDurationSeconds: plannedExercises.targetDurationSeconds,
                  targetDistanceM: plannedExercises.targetDistanceM,
                  restSeconds: plannedExercises.restSeconds,
                  progressionStrategy: plannedExercises.progressionStrategy,
                  sourceType: plannedExercises.sourceType,
                  note: plannedExercises.note,
                })
                .from(plannedExercises)
                .where(inArray(plannedExercises.workoutDayId, dayIds))
                .orderBy(asc(plannedExercises.position), asc(plannedExercises.id)),
            ]);

      const storedOrderingIsValid = days.every((day) => {
        const dayGroups = groups.filter((group) => group.workoutDayId === day.id);
        const dayExercises = planned.filter((row) => row.workoutDayId === day.id);
        if (
          !hasContiguousPositions(dayGroups) ||
          !hasContiguousPositions(dayExercises)
        ) {
          return false;
        }

        const nextGroupPosition = new Map<string, number>();
        return dayExercises.every((row) => {
          if (row.groupId === null) return row.groupPosition === null;

          const expected = nextGroupPosition.get(row.groupId) ?? 0;
          nextGroupPosition.set(row.groupId, expected + 1);
          return row.groupPosition === expected;
        });
      });

      if (!storedOrderingIsValid) {
        return { ok: false, reason: "invalid" } as const;
      }

      const exerciseIds = [...new Set(planned.map((row) => row.exerciseId))];
      const canonical =
        exerciseIds.length === 0
          ? []
          : await tx
              .select({
                id: exercises.id,
                active: exercises.active,
                modality: exercises.modality,
                laterality: exercises.laterality,
              })
              .from(exercises)
              .where(inArray(exercises.id, exerciseIds))
              .for("share")
              .orderBy(asc(exercises.id));
      const canonicalById = new Map(canonical.map((row) => [row.id, row]));

      const persistedPlan = cyclePlanSchema.safeParse({
        startsOn: cycle.startsOn,
        goal: cycle.goal,
        days: days.map((day) => ({
          dayOffset: day.dayOffset,
          name: day.name,
          isRest: day.isRest,
          estimatedMinutes: day.estimatedMinutes,
          notes: day.notes ?? undefined,
          groups: groups
            .filter((group) => group.workoutDayId === day.id)
            .map((group) => ({
              id: group.id,
              kind: group.kind,
              label: group.label,
              rounds: group.rounds,
              restSecondsAfter: group.restSecondsAfter,
            })),
          exercises: planned
            .filter((row) => row.workoutDayId === day.id)
            .map((row) => ({
              id: row.id,
              exerciseId: row.exerciseId,
              groupId: row.groupId,
              sets: row.sets,
              plannedSets: row.plannedSets,
              repMin: row.repMin,
              repMax: row.repMax,
              targetLoadKg: numeric(row.targetLoadKg),
              targetAssistedLoadKg: numeric(row.targetAssistedLoadKg),
              targetRir: row.targetRir,
              targetRpe: numeric(row.targetRpe),
              targetDurationSeconds: row.targetDurationSeconds,
              targetDistanceM: numeric(row.targetDistanceM),
              restSeconds: row.restSeconds,
              progressionStrategy: row.progressionStrategy,
              sourceType: row.sourceType,
              note: row.note ?? undefined,
            })),
        })),
      });

      if (!persistedPlan.success || canonical.length !== exerciseIds.length) {
        return { ok: false, reason: "invalid" } as const;
      }

      for (const row of planned) {
        const exercise = canonicalById.get(row.exerciseId);
        if (
          !exercise?.active ||
          validatePlannedTargets(exercise, {
            repMin: row.repMin,
            plannedSets: row.plannedSets,
            repMax: row.repMax,
            targetLoadKg: row.targetLoadKg,
            targetAssistedLoadKg: row.targetAssistedLoadKg,
            targetRir: row.targetRir,
            targetRpe: row.targetRpe,
            targetDurationSeconds: row.targetDurationSeconds,
            targetDistanceM: row.targetDistanceM,
          })
        ) {
          return { ok: false, reason: "invalid" } as const;
        }
      }

      /**
       * A generated plan is checked once more against the user as they are
       * now, not as they were when it was written (docs/AI_SAFETY.md, the
       * human-approval step). Equipment gets unticked, restrictions get added,
       * exercises get retired, and a day can be dragged onto a weekday the
       * user does not train — all after the draft was accepted.
       *
       * A hand-written cycle skips this: its plan is the user's own decision,
       * and the gates exist to bound what a generator may hand them.
       */
      if (cycle.planDraftId !== null) {
        const planning = await loadPlanningContext(userId, tx);

        // No usable profile means the questions the gates ask have no answers,
        // and an unanswerable safety check is a failed one.
        if (planning === null) return { ok: false, reason: "invalid" } as const;

        const stale = revalidateStoredCycle(persistedPlan.data, planning.gates);
        if (stale.length > 0) return { ok: false, reason: "invalid" } as const;
      }

      /**
       * Only a draft goes live, and that is decided by the statement rather
       * than by the read above.
       *
       * Re-activating a completed cycle would reopen history that sessions are
       * already logged against — and a pre-read cannot prevent it, because
       * under READ COMMITTED two activations of the same draft both see
       * `draft` before either commits, and the second re-stamps `approved_at`
       * on a cycle that is already live. The same read-then-write shape had to
       * be fixed once already in the custom exercise create.
       */
      await captureCycleRevision(tx, userId, cycleId);
      const activated = await tx
        .update(trainingCycles)
        .set({ status: "active", approvedAt: activatedAt })
        .where(and(eq(trainingCycles.id, cycleId), eq(trainingCycles.status, "draft")))
        .returning({ id: trainingCycles.id });

      if (activated.length === 0) return { ok: false, reason: "not_draft" } as const;
      await advanceCycleRevision(tx, userId, cycleId);

      // Stamped only now, once the cycle is actually live: the draft's record
      // of a decision and the cycle's state are written by the same commit, so
      // an approved draft always has a cycle behind it.
      if (cycle.planDraftId !== null) {
        await markDecided(tx, userId, cycle.planDraftId, "approved");
      }

      return { ok: true, activatedAt } as const;
    });
  } catch (error) {
    // The index fired: this user already has a live cycle. A conflict, not a
    // fault — the caller has to finish or archive the current one first.
    if (isUniqueViolation(error)) {
      return { ok: false, reason: "already_active" };
    }
    throw error;
  }
}

function numeric(value: string | null): number | null {
  return value === null ? null : Number(value);
}

function hasContiguousPositions(rows: readonly { position: number }[]): boolean {
  return rows.every((row, index) => row.position === index);
}
