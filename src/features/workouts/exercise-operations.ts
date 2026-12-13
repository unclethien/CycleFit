"use client";

import { enqueueOperation } from "@/lib/offline/queue";
import { newOperationId } from "@/lib/offline/uuid";
import { sessionQueueGroup } from "@/features/workouts/start-workout";
import type { OfflineDb } from "@/lib/offline/db";

/**
 * The two mutations that target an EXERCISE log rather than a set.
 *
 * Separate from `set-operations.ts` for the reason that module is separate from
 * the components: what an operation names is the entity it will be applied to,
 * and getting it wrong is not a rendering bug but a flag filed against the wrong
 * exercise. Every writer in `set-operations.ts` addresses a `set_logs` row;
 * these address an `exercise_logs` row. Keeping the two lists apart is what
 * makes that readable at the call site.
 *
 * Like the set writers, each is one awaited write to disk and nothing else.
 * Deciding when to send belongs to the engine, and telling the user what
 * happened belongs to the card.
 */

type ExerciseContext = {
  sessionId: string;
  exerciseLogId: string;
};

/**
 * Records — or clears — pain on one exercise.
 *
 * PRODUCT_SPEC §17: pain blocks progression. The flag is therefore a data point
 * a later phase reads, not a note to the user, which is why it is an operation
 * rather than component state.
 *
 * `note` is omitted rather than sent empty when there is nothing to say. The
 * server writes `exercise_logs.notes` only when the field is present, so an
 * absent note leaves whatever is already there — sending `""` would erase it.
 */
export async function flagPain(
  db: OfflineDb,
  input: ExerciseContext & { painFlag: boolean; note?: string },
): Promise<void> {
  await enqueueOperation(db, {
    operation: {
      operationId: newOperationId(),
      kind: "flag_pain",
      entityId: input.exerciseLogId,
      payload: {
        painFlag: input.painFlag,
        ...(input.note === undefined ? {} : { note: input.note }),
      },
    },
    queueGroup: sessionQueueGroup(input.sessionId),
  });
}

/**
 * Swaps which exercise one logged row is for, keeping the row itself.
 *
 * The plan row behind the log is deliberately not named in the payload: the
 * server updates `exercise_id`, `substituted`, `substitution_reason` and
 * `substituted_at` and never touches `planned_exercise_id` (`sessions.ts`), so
 * the substituted
 * exercise keeps the targets, the rest length and the group of the row it
 * replaced. The client projection mirrors that; see `applySubstitute`.
 *
 * `reason` follows the same absent-means-leave-alone rule as `note` above.
 */
export async function substituteExercise(
  db: OfflineDb,
  input: ExerciseContext & { exerciseId: string; reason?: string; now?: Date },
): Promise<void> {
  await enqueueOperation(db, {
    operation: {
      operationId: newOperationId(),
      kind: "substitute_exercise",
      entityId: input.exerciseLogId,
      payload: {
        exerciseId: input.exerciseId,
        ...(input.reason === undefined ? {} : { reason: input.reason }),
        // Stamped like a tick (`completeSet`), on the same clock.
        substitutedAt: (input.now ?? new Date()).toISOString(),
      },
    },
    queueGroup: sessionQueueGroup(input.sessionId),
  });
}
