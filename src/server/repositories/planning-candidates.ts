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
import {
  summarizeRestrictionImpact,
  type RestrictionImpactItem,
} from "@/domain/planning/restriction-impact";
import { db, type TransactionRunner } from "@/server/db/client";
import {
  equipment,
  exerciseEquipment,
  exerciseMovementPatterns,
  exercises,
  movementPatterns,
  movementRestrictions,
  userEquipment,
  userProfiles,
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

const BODYWEIGHT_EQUIPMENT_SLUG = "bodyweight";

/** Effective equipment slugs: owning nothing still allows bodyweight movements. */
async function effectiveEquipmentSlugsFor(
  userId: string,
  tx: TransactionRunner,
): Promise<string[]> {
  const equipmentRows = await tx
    .select({ slug: equipment.slug })
    .from(userEquipment)
    .innerJoin(equipment, eq(equipment.id, userEquipment.equipmentId))
    .where(eq(userEquipment.userId, userId));

  const slugs = equipmentRows.map((row) => row.slug);
  return slugs.length === 0 ? [BODYWEIGHT_EQUIPMENT_SLUG] : slugs;
}

async function readActiveRestrictions(
  userId: string,
  tx: TransactionRunner,
): Promise<{
  restrictions: PlannerRestriction[];
  restrictedExerciseIds: string[];
}> {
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

  return { restrictions, restrictedExerciseIds };
}

async function readCandidateRows(
  userId: string,
  equipmentSlugs: readonly string[],
  tx: TransactionRunner,
  extraWhere?: ReturnType<typeof inArray>,
): Promise<PlanCandidate[]> {
  if (equipmentSlugs.length === 0) return [];

  const conditions = [
    eq(exercises.active, true),
    visibleExercisesFor(userId),
    inArray(equipment.slug, [...equipmentSlugs]),
  ];
  if (extraWhere) conditions.push(extraWhere);

  return tx
    .select({
      exerciseId: exercises.id,
      name: exercises.name,
      slug: exercises.slug,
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
    .where(and(...conditions));
}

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
  const equipmentSlugs = await effectiveEquipmentSlugsFor(userId, tx);
  const { restrictions, restrictedExerciseIds } = await readActiveRestrictions(
    userId,
    tx,
  );

  const rows = await readCandidateRows(userId, equipmentSlugs, tx);

  const candidates = selectCandidates(rows, {
    experience,
    equipmentSlugs: new Set(equipmentSlugs),
    restrictedPatternSlugs: restrictedPatternSlugsOf({ restrictions }),
    restrictedExerciseIds: new Set(restrictedExerciseIds),
  });

  return { candidates, equipmentSlugs, restrictions, restrictedExerciseIds };
}

/**
 * What each active movement-pattern restriction keeps out of the user's plans,
 * computed over the same visible exercises and equipment the candidate pool uses.
 */
export async function findRestrictionImpact(
  userId: string,
  experience?: PlannerProfile["experience"],
  tx: TransactionRunner = db,
): Promise<RestrictionImpactItem[]> {
  const { restrictions, restrictedExerciseIds } = await readActiveRestrictions(
    userId,
    tx,
  );
  const restrictedPatterns = restrictedPatternSlugsOf({ restrictions });
  if (restrictedPatterns.size === 0) return [];

  let resolvedExperience = experience;
  if (resolvedExperience === undefined) {
    const [profile] = await tx
      .select({ trainingExperience: userProfiles.trainingExperience })
      .from(userProfiles)
      .where(eq(userProfiles.userId, userId))
      .limit(1);
    resolvedExperience = profile?.trainingExperience ?? "advanced";
  }

  const equipmentSlugs = await effectiveEquipmentSlugsFor(userId, tx);
  const rows = await readCandidateRows(
    userId,
    equipmentSlugs,
    tx,
    inArray(movementPatterns.slug, [...restrictedPatterns]),
  );

  return summarizeRestrictionImpact(rows, {
    experience: resolvedExperience,
    equipmentSlugs: new Set(equipmentSlugs),
    restrictions,
    restrictedExerciseIds: new Set(restrictedExerciseIds),
  });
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

  const equipmentSlugs = await effectiveEquipmentSlugsFor(userId, tx);
  const rows = await readCandidateRows(
    userId,
    equipmentSlugs,
    tx,
    inArray(exercises.id, [...exerciseIds]),
  );

  // One candidate per exercise: a row joined twice through two owned pieces of
  // equipment is the same exercise, and the gates read the first match.
  const byId = new Map<string, PlanCandidate>();
  for (const row of rows) {
    if (!byId.has(row.exerciseId)) byId.set(row.exerciseId, row);
  }
  return [...byId.values()];
}
