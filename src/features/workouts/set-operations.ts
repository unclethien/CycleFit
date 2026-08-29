"use client";

import { enqueueOperation } from "@/lib/offline/queue";
import { newOperationId } from "@/lib/offline/uuid";
import { toKilograms, type EntryUnit } from "@/lib/workouts/load-units";
import { sessionQueueGroup } from "@/features/workouts/start-workout";
import type { OfflineDb } from "@/lib/offline/db";
import type { EffortScale, SetEntry } from "@/lib/workouts/set-entry";

/**
 * The four set mutations, as the queue carries them (OFFLINE_SYNC.md §4).
 *
 * Each is one awaited write to disk and nothing else. Deciding when to send
 * belongs to the engine, and telling the user what happened belongs to the row
 * — so these neither drain nor report, they only make work durable.
 *
 * Separate from the components for the reason `start-workout.ts` is: what a tap
 * enqueues is the record of a set someone actually performed, and getting the
 * entity ids wrong is not a rendering bug but a workout filed against the wrong
 * rows. `complete_set`, `edit_set` and `remove_set` all target the SET's id;
 * `add_set` mints a new one and names its parent in the payload.
 */

type SetContext = {
  sessionId: string;
  unit: EntryUnit;
  effortScale: EffortScale;
};

/**
 * The measurements a strength row records.
 *
 * `entryUnit` rides along with the load rather than being inferred later: the
 * column stores kilograms, and how the user typed the number is the only thing
 * that says whether `61.23` should read back as 135 lb or as 61.23 kg.
 *
 * A field the user left blank is omitted rather than sent as zero. An operation
 * is a partial update on the server, so a zero would record "lifted nothing"
 * where absence records "did not say".
 */
function measurementsFrom(
  entry: SetEntry,
  { unit, effortScale }: Pick<SetContext, "unit" | "effortScale">,
): Record<string, unknown> {
  return {
    ...(entry.load === null
      ? {}
      : { loadKg: toKilograms(entry.load, unit), entryUnit: unit }),
    ...(entry.reps === null ? {} : { reps: entry.reps }),
    ...(entry.effort === null
      ? {}
      : effortScale === "rpe"
        ? { rpe: entry.effort, effortScale: "rpe" }
        : { rir: entry.effort, effortScale: "rir" }),
  };
}

export async function completeSet(
  db: OfflineDb,
  input: SetContext & { setLogId: string; entry: SetEntry; now?: Date },
): Promise<void> {
  await enqueueOperation(db, {
    operation: {
      operationId: newOperationId(),
      kind: "complete_set",
      entityId: input.setLogId,
      payload: {
        ...measurementsFrom(input.entry, input),
        completedAt: (input.now ?? new Date()).toISOString(),
      },
    },
    queueGroup: sessionQueueGroup(input.sessionId),
  });
}

/**
 * Corrects a set already recorded. Never clears `completed` — removing a set is
 * what `removeSet` is for, and the server applier holds the same rule.
 *
 * Returns false without enqueuing when the row holds nothing to say. The
 * operation schema rejects an edit that names no field, so this would throw;
 * refusing quietly is right because there is no user-visible act to report.
 *
 * Note the shape of what an edit can express: an absent field means "leave this
 * alone", so clearing a number the user already recorded is not something this
 * operation can say. That is the server contract as Slice A shipped it.
 */
export async function editSet(
  db: OfflineDb,
  input: SetContext & { setLogId: string; entry: SetEntry },
): Promise<boolean> {
  const payload = measurementsFrom(input.entry, input);
  if (Object.keys(payload).length === 0) return false;

  await enqueueOperation(db, {
    operation: {
      operationId: newOperationId(),
      kind: "edit_set",
      entityId: input.setLogId,
      payload,
    },
    queueGroup: sessionQueueGroup(input.sessionId),
  });

  return true;
}

/**
 * Adds a set the plan did not contain.
 *
 * The set's id is minted here, on the device, for the same reason the whole
 * session tree is: a set added in airplane mode has to be referable by every
 * later operation before any server has seen it.
 */
export async function addSet(
  db: OfflineDb,
  input: Pick<SetContext, "sessionId"> & {
    exerciseLogId: string;
    setNumber: number;
  },
): Promise<string> {
  const setLogId = newOperationId();

  await enqueueOperation(db, {
    operation: {
      operationId: newOperationId(),
      kind: "add_set",
      entityId: setLogId,
      payload: { exerciseLogId: input.exerciseLogId, setNumber: input.setNumber },
    },
    queueGroup: sessionQueueGroup(input.sessionId),
  });

  return setLogId;
}

export async function removeSet(
  db: OfflineDb,
  input: Pick<SetContext, "sessionId"> & { setLogId: string },
): Promise<void> {
  await enqueueOperation(db, {
    operation: {
      operationId: newOperationId(),
      kind: "remove_set",
      entityId: input.setLogId,
      // Nothing to say beyond which set: the id is in the envelope.
      payload: {},
    },
    queueGroup: sessionQueueGroup(input.sessionId),
  });
}
