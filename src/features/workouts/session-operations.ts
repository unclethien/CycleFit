"use client";

import { enqueueOperation } from "@/lib/offline/queue";
import { newOperationId } from "@/lib/offline/uuid";
import { sessionQueueGroup } from "@/features/workouts/start-workout";
import type { OfflineDb } from "@/lib/offline/db";

/**
 * The two mutations that END a workout.
 *
 * A third module beside `set-operations.ts` and `exercise-operations.ts`, split
 * on the same line those two are split on: what an operation names is the entity
 * it will be applied to. Those address a `set_logs` row and an `exercise_logs`
 * row; these address the `workout_sessions` row itself, and getting that wrong
 * would end a workout while claiming to annotate an exercise.
 *
 * Both write to the SESSION's queue group, behind every set operation already in
 * it. §6 drains a group FIFO, so the end operation arrives after the last set it
 * follows — which is what keeps the server from closing a session and then
 * receiving sets for it.
 *
 * Neither of these needs a projection applier, and that is worth stating because
 * the absence looks like an omission. `resolveBaseSession` reads end operations
 * out of the queue itself (`isEndedInQueue`) and resolves to no active session
 * before `projectPendingOps` is ever called, so an applier registered for either
 * kind could not run. The resolver owns the end state.
 */

/**
 * Finishes a workout: durable on disk first, then sent (§4).
 *
 * The payload is built by `toFinishPayload`, which omits an unanswered question
 * rather than sending null — the server strips undefined, so an absent energy
 * leaves whatever `start_session` recorded.
 */
export async function finishWorkout(
  db: OfflineDb,
  input: {
    sessionId: string;
    payload: {
      completedAt: string;
      energy?: number;
      soreness?: number;
      notes?: string;
    };
  },
): Promise<void> {
  await enqueueOperation(db, {
    operation: {
      operationId: newOperationId(),
      kind: "finish_session",
      entityId: input.sessionId,
      payload: input.payload,
    },
    queueGroup: sessionQueueGroup(input.sessionId),
  });
}

/**
 * Abandons a workout, keeping everything logged in it.
 *
 * The applier updates `status` and `completed_at` and touches no log
 * (`sessions.ts`): an abandoned workout still happened, and PRODUCT_SPEC §17
 * does not let a status change quietly delete performance. There is no payload
 * beyond the instant, so there is nothing for the caller to answer — which is
 * why this takes no form, unlike finishing.
 */
export async function abandonWorkout(
  db: OfflineDb,
  input: { sessionId: string; completedAt: string },
): Promise<void> {
  await enqueueOperation(db, {
    operation: {
      operationId: newOperationId(),
      kind: "abandon_session",
      entityId: input.sessionId,
      payload: { completedAt: input.completedAt },
    },
    queueGroup: sessionQueueGroup(input.sessionId),
  });
}
