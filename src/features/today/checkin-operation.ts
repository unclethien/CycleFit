import type { OfflineDb } from "@/lib/offline/db";
import { CHECKIN_QUEUE_GROUP, enqueueOperation } from "@/lib/offline/queue";
import { newOperationId } from "@/lib/offline/uuid";
import type { OperationOf } from "@/lib/workouts/operations";

/**
 * The one way a check-in reaches the queue.
 *
 * Shared by the Today check-in sheet and the workout's bodyweight prompt, so a
 * weigh-in taken at the rack is the same operation the morning check-in would
 * have written — the applier upserts on (user, date), and `bodyweightKg` lands
 * in `bodyweight_entries` either way.
 *
 * Client-minted entity id: a check-in written in airplane mode already refers
 * to an id no server has seen. The group key is never the entity id — a
 * check-in belongs to no session, and IndexedDB does not index an absent key,
 * so a row keyed that way would be invisible to the drain and never send.
 */
export function queueCheckin(
  db: OfflineDb,
  payload: OperationOf<"checkin">["payload"],
): ReturnType<typeof enqueueOperation> {
  return enqueueOperation(db, {
    operation: {
      operationId: newOperationId(),
      kind: "checkin",
      entityId: newOperationId(),
      payload,
    },
    queueGroup: CHECKIN_QUEUE_GROUP,
  });
}
