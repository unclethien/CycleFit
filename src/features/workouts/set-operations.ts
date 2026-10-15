"use client";

import { rirForFeel, type Feel } from "@/domain/progression/effort";
import { enqueueOperation, enqueueOperations } from "@/lib/offline/queue";
import { newOperationId } from "@/lib/offline/uuid";
import { toKilograms, type EntryUnit } from "@/lib/workouts/load-units";
import { sessionQueueGroup } from "@/features/workouts/start-workout";
import type { OfflineDb } from "@/lib/offline/db";
import type { SetVariant } from "@/lib/workouts/modality";
import { isMeasured, type SetEntry } from "@/lib/workouts/set-entry";
import type { SET_SIDES } from "@/lib/workouts/operations";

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
  /** Which controls the row showed, and therefore which fields it may speak for. */
  variant: SetVariant;
  /** Best known bodyweight, captured only by bodyweight-based variants. */
  bodyweightKg: number | null;
};

type SetSide = (typeof SET_SIDES)[number];

/**
 * The measurements a row records — and only the ones it actually showed.
 *
 * Driven by the variant's own field list rather than by whatever the entry
 * happens to hold, because the wire format is wide-nullable by design
 * (DATA_MODEL.md): a treadmill payload carrying a load would serialise, store
 * and read back perfectly happily as a lie about what was performed. What the
 * user could see is the only thing they can be said to have recorded.
 *
 * `entryUnit` rides along with a load rather than being inferred later: the
 * column stores kilograms, and how the user typed the number is the only thing
 * that says whether `61.23` should read back as 135 lb or as 61.23 kg.
 *
 * A field the user left blank is omitted rather than sent as zero. An operation
 * is a partial update on the server, so a zero would record "lifted nothing"
 * where absence records "did not say".
 */
function measurementsFrom(
  entry: SetEntry,
  {
    unit,
    variant,
    bodyweightKg,
  }: Pick<SetContext, "unit" | "variant" | "bodyweightKg">,
): Record<string, unknown> {
  const payload: Record<string, unknown> = {};

  // Effort is no cell of the row: how a set felt is filed by `editSetFeel`.
  for (const field of variant.fields.filter(isMeasured)) {
    const value = entry[field];
    if (value === null) continue;

    switch (field) {
      case "load":
        payload.loadKg = toKilograms(value, unit);
        payload.entryUnit = unit;
        break;
      case "addedLoad":
        payload.addedLoadKg = toKilograms(value, unit);
        payload.entryUnit = unit;
        break;
      case "assistedLoad":
        payload.assistedLoadKg = toKilograms(value, unit);
        payload.entryUnit = unit;
        break;
      case "reps":
        payload.reps = value;
        break;
      case "duration":
        payload.durationSeconds = value;
        break;
      case "distance":
        payload.distanceM = value;
        break;
      case "speed":
        payload.speedKmh = value;
        break;
      case "incline":
        payload.inclinePct = value;
        break;
    }
  }

  if (
    bodyweightKg !== null &&
    (variant.kind === "bodyweight" || variant.kind === "assisted")
  ) {
    payload.bodyweightKg = bodyweightKg;
  }

  return payload;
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
 * Files how a ticked set felt: Hard, Right or Easy, saved as the reps in
 * reserve 0, 2 or 4 (DATA_MODEL.md).
 *
 * The payload is the rating and nothing else. `editSet` rebuilds every cell of
 * the row from a draft and follows the profile's scale, so reusing it would
 * rewrite the set's load and reps from whatever the cells show and could file
 * the rating as RPE. The scale is fixed here, so a feeling is always one scale.
 *
 * The caller files nothing when the set already says this word: an edit that
 * changes nothing is not an act worth a ledger entry.
 */
export async function editSetFeel(
  db: OfflineDb,
  input: Pick<SetContext, "sessionId"> & { setLogId: string; feel: Feel },
): Promise<void> {
  await enqueueOperation(db, {
    operation: {
      operationId: newOperationId(),
      kind: "edit_set",
      entityId: input.setLogId,
      payload: { rir: rirForFeel(input.feel), effortScale: "rir" },
    },
    queueGroup: sessionQueueGroup(input.sessionId),
  });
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
    /**
     * One operation per side, sharing the set number — the same convention
     * `materializeSession` follows, so a set added mid-workout is shaped like
     * the ones the plan produced rather than like a bilateral orphan among them.
     */
    sides: readonly SetSide[];
  },
): Promise<string[]> {
  const ids = input.sides.map(() => newOperationId());
  const operations = input.sides.map((side, index) => {
    const siblingSetLogId = ids.length === 2 ? ids[1 - index] : undefined;
    return {
      operation: {
        operationId: newOperationId(),
        kind: "add_set",
        entityId: ids[index]!,
        payload: {
          exerciseLogId: input.exerciseLogId,
          setNumber: input.setNumber,
          ...(side === "both" ? {} : { side }),
          ...(siblingSetLogId === undefined ? {} : { siblingSetLogId }),
        },
      },
      queueGroup: sessionQueueGroup(input.sessionId),
    } as const;
  });

  await enqueueOperations(db, operations);

  return ids;
}

export async function removeSet(
  db: OfflineDb,
  input: Pick<SetContext, "sessionId"> & { setLogIds: readonly string[] },
): Promise<void> {
  await enqueueOperations(
    db,
    input.setLogIds.map((setLogId, index) => {
      const siblingSetLogId =
        input.setLogIds.length === 2 ? input.setLogIds[1 - index] : undefined;
      return {
        operation: {
          operationId: newOperationId(),
          kind: "remove_set",
          entityId: setLogId,
          payload: siblingSetLogId === undefined ? {} : { siblingSetLogId },
        },
        queueGroup: sessionQueueGroup(input.sessionId),
      } as const;
    }),
  );
}
