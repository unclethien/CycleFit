import "server-only";
import { and, eq, inArray, sql } from "drizzle-orm";

import {
  restrictedPatternSlugsOf,
  selectCandidates,
} from "@/domain/planning/candidate-pool";
import type {
  PlanCandidate,
  PlannerProfile,
  PlannerRestriction,
} from "@/domain/planning/contract";
import { db, type TransactionRunner } from "@/server/db/client";
import {
  equipment,
  exerciseEquipment,
  exerciseMovementPatterns,
  exercises,
  movementPatterns,
  movementRestrictions,
  userEquipment,
} from "@/server/db/schema";
import { visibleExercisesFor } from "@/server/repositories/exercises";

/**
 * The read behind the candidate pool (docs/AI_SAFETY.md gates 3, 4 and 5).
 *
 * One query per fact, then the pure selection in
 * `@/domain/planning/candidate-pool` decides what survives. The split is
 * deliberate: the filtering rules are the safety rules, and they are unit
 * tested against fixtures rather than inferred from a WHERE clause nobody can
 * exercise without a database.
 *
 * The join is an inner join on rank-1 pattern and primary equipment, so an
 * exercise missing either simply never becomes a candidate. That is the right
 * default — the template picks by pattern and the gate checks by equipment, so
 * a row with neither is a row nothing downstream could reason about.
 */

/**
 * The slugs of the muscles an exercise works: its `target` muscles, or its
 * `primary` ones when it has no `target`, since a custom exercise is written
 * with `primary` only (docs/DATA_MODEL.md).
 *
 * A correlated subquery rather than a join, because the selects below are
 * already multi-row joins and a one-to-many join would repeat every row once
 * per muscle. The correlation is the literal `exercises.id` for the reason
 * `aggregateRelations` in the exercise repository gives: an interpolated column
 * renders unqualified inside a projection and silently correlates to nothing.
 */
const targetMuscleSlugs = sql<string[]>`(
  select coalesce(array_agg(m.slug order by m.slug), '{}')
  from exercise_muscles em
  join muscles m on m.id = em.muscle_id
  where em.exercise_id = exercises.id
    and em.role = case
      when exists (
        select 1 from exercise_muscles et
        where et.exercise_id = exercises.id and et.role = 'target'
      ) then 'target'::exercise_muscle_role
      else 'primary'::exercise_muscle_role
    end
)`;

export type PlanningCandidatePool = {
  /** Already filtered and capped — safe to put in a prompt as-is. */
  candidates: PlanCandidate[];
  /** The user's equipment, for the gate that re-checks the pool afterwards. */
  equipmentSlugs: string[];
  /** Active restrictions, in the shape the planner profile carries. */
  restrictions: PlannerRestriction[];
  /** Exercise-scoped restrictions, which no pattern slug can express. */
  restrictedExerciseIds: string[];
};

/**
 * Everything a first-cycle generation needs to know about what this user may
 * be given, read once and filtered in memory.
 *
 * `experience` comes from the caller rather than a profile read here so the
 * generation service owns the profile in one place; this module answers only
 * "which exercises", never "who is this".
 */
export async function findPlanningCandidates(
  userId: string,
  experience: PlannerProfile["experience"],
  tx: TransactionRunner = db,
): Promise<PlanningCandidatePool> {
  // One connection serves a transaction, so its queries run one after another.
  const equipmentRows = await tx
    .select({ slug: equipment.slug })
    .from(userEquipment)
    .innerJoin(equipment, eq(equipment.id, userEquipment.equipmentId))
    .where(eq(userEquipment.userId, userId));
  const restrictionRows = await tx
    .select({
      description: movementRestrictions.description,
      patternSlug: movementPatterns.slug,
      exerciseId: movementRestrictions.exerciseId,
    })
    .from(movementRestrictions)
    .leftJoin(
      movementPatterns,
      eq(movementPatterns.id, movementRestrictions.movementPatternId),
    )
    .where(
      and(
        eq(movementRestrictions.userId, userId),
        eq(movementRestrictions.active, true),
      ),
    );

  const restrictions: PlannerRestriction[] = restrictionRows.map((row) => ({
    description: row.description,
    movementPatternSlug: row.patternSlug,
  }));

  const restrictedExerciseIds = restrictionRows
    .map((row) => row.exerciseId)
    .filter((id): id is string => id !== null);

  const equipmentSlugs = equipmentRows.map((row) => row.slug);

  // No equipment means no primary-equipment match is possible, and the pool
  // would come back empty anyway. Skip the catalog scan rather than run it.
  if (equipmentSlugs.length === 0) {
    return { candidates: [], equipmentSlugs, restrictions, restrictedExerciseIds };
  }

  const rows = await tx
    .select({
      exerciseId: exercises.id,
      name: exercises.name,
      modality: exercises.modality,
      assisted: exercises.assisted,
      laterality: exercises.laterality,
      difficulty: exercises.difficulty,
      patternSlug: movementPatterns.slug,
      equipmentSlug: equipment.slug,
      targetMuscles: targetMuscleSlugs,
    })
    .from(exercises)
    .innerJoin(
      exerciseMovementPatterns,
      and(
        eq(exerciseMovementPatterns.exerciseId, exercises.id),
        eq(exerciseMovementPatterns.rank, 1),
      ),
    )
    .innerJoin(
      movementPatterns,
      eq(movementPatterns.id, exerciseMovementPatterns.movementPatternId),
    )
    .innerJoin(
      exerciseEquipment,
      and(
        eq(exerciseEquipment.exerciseId, exercises.id),
        eq(exerciseEquipment.role, "primary"),
      ),
    )
    .innerJoin(equipment, eq(equipment.id, exerciseEquipment.equipmentId))
    .innerJoin(
      userEquipment,
      and(
        eq(userEquipment.equipmentId, equipment.id),
        eq(userEquipment.userId, userId),
      ),
    )
    .where(and(eq(exercises.active, true), visibleExercisesFor(userId)));

  const candidates = selectCandidates(rows, {
    experience,
    equipmentSlugs: new Set(equipmentSlugs),
    restrictedPatternSlugs: restrictedPatternSlugsOf({ restrictions }),
    restrictedExerciseIds: new Set(restrictedExerciseIds),
  });

  return { candidates, equipmentSlugs, restrictions, restrictedExerciseIds };
}

/**
 * The same catalog read, narrowed to named exercises and with no selection
 * applied.
 *
 * The pool read above caps a pattern and ceilings the difficulty, which is the
 * right shape for "pick something for this user" but the wrong one for "this
 * exercise was explicitly approved": an approved exercise that lost the cap
 * would be rejected by gate 3 as if it had never been offered. The joins stay
 * identical, so an exercise still needs a rank-1 pattern and a primary piece
 * of equipment the user owns to be plannable at all.
 */
export async function findPlanningCandidatesByIds(
  userId: string,
  exerciseIds: readonly string[],
  tx: TransactionRunner = db,
): Promise<PlanCandidate[]> {
  if (exerciseIds.length === 0) return [];

  const rows = await tx
    .select({
      exerciseId: exercises.id,
      name: exercises.name,
      modality: exercises.modality,
      assisted: exercises.assisted,
      laterality: exercises.laterality,
      difficulty: exercises.difficulty,
      patternSlug: movementPatterns.slug,
      equipmentSlug: equipment.slug,
      targetMuscles: targetMuscleSlugs,
    })
    .from(exercises)
    .innerJoin(
      exerciseMovementPatterns,
      and(
        eq(exerciseMovementPatterns.exerciseId, exercises.id),
        eq(exerciseMovementPatterns.rank, 1),
      ),
    )
    .innerJoin(
      movementPatterns,
      eq(movementPatterns.id, exerciseMovementPatterns.movementPatternId),
    )
    .innerJoin(
      exerciseEquipment,
      and(
        eq(exerciseEquipment.exerciseId, exercises.id),
        eq(exerciseEquipment.role, "primary"),
      ),
    )
    .innerJoin(equipment, eq(equipment.id, exerciseEquipment.equipmentId))
    .innerJoin(
      userEquipment,
      and(
        eq(userEquipment.equipmentId, equipment.id),
        eq(userEquipment.userId, userId),
      ),
    )
    .where(
      and(
        eq(exercises.active, true),
        visibleExercisesFor(userId),
        inArray(exercises.id, [...exerciseIds]),
      ),
    );

  // One candidate per exercise: a row joined twice through two owned pieces of
  // equipment is the same exercise, and the gates read the first match.
  const byId = new Map<string, PlanCandidate>();
  for (const row of rows) {
    if (!byId.has(row.exerciseId)) byId.set(row.exerciseId, row);
  }
  return [...byId.values()];
}
