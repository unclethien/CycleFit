import "server-only";
import { and, eq, inArray } from "drizzle-orm";

import { db, type TransactionRunner } from "@/server/db/client";
import { exerciseMovementPatterns, movementPatterns } from "@/server/db/schema";

/**
 * The exercise taxonomy as the rest of the server asks about it.
 *
 * `exercise_movement_patterns` is ranked, and rank 1 is the catalog's own
 * statement of what an exercise primarily IS. Two features depend on that one
 * answer — the cycle review's pattern coverage and the shorter-workout
 * protection rule — and they have to agree, because a lift the review calls a
 * hinge and the duration chooser calls an accessory would be dropped from a
 * short session and then reported as a gap in the same fortnight.
 */

/** The rank-1 pattern slug of each exercise named; absent where it has none. */
export async function findPatternSlugs(
  exerciseIds: readonly string[],
  tx: TransactionRunner = db,
): Promise<Map<string, string | null>> {
  if (exerciseIds.length === 0) return new Map();

  const rows = await tx
    .select({
      exerciseId: exerciseMovementPatterns.exerciseId,
      slug: movementPatterns.slug,
    })
    .from(exerciseMovementPatterns)
    .innerJoin(
      movementPatterns,
      eq(movementPatterns.id, exerciseMovementPatterns.movementPatternId),
    )
    .where(
      and(
        inArray(exerciseMovementPatterns.exerciseId, [...exerciseIds]),
        eq(exerciseMovementPatterns.rank, 1),
      ),
    );

  return new Map(rows.map((row) => [row.exerciseId, row.slug]));
}
