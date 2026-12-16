"use client";

import { rirForFeel, type Feel } from "@/domain/progression/effort";
import { enqueueOperation, enqueueOperations } from "@/lib/offline/queue";
import { newOperationId } from "@/lib/offline/uuid";
import { toKilograms, type EntryUnit } from "@/lib/workouts/load-units";
import { sessionQueueGroup } from "@/features/workouts/start-workout";
import type { OfflineDb } from "@/lib/offline/db";
import type { SetVariant } from "@/lib/workouts/modality";
import {
  isMeasured,
  type MeasuredField,
  type SetEntry,
} from "@/lib/workouts/set-entry";
import type { SET_SIDES } from "@/lib/workouts/operations";
import type { SnapshotActiveSessionPayload } from "@/lib/workouts/snapshot";

/**
 * The set mutations, as the queue carries them (OFFLINE_SYNC.md §4).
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
  /** What the set holds now, so an emptied cell can clear it. */
  stored: StoredMeasurements;
  /**
   * The cells the row shows blank. Only these may clear a stored value: a
   * cell holding text that is not a number has no value either, but the lifter
   * did not empty it, so it must never erase what the set holds. Absent means
   * none, so a caller that cannot say clears nothing.
   */
  blank?: readonly MeasuredField[];
};

type SetSide = (typeof SET_SIDES)[number];

/**
 * What the set already holds, as the snapshot carries it: the only way to tell
 * a cell the lifter emptied on a stored value (a clear) from one that was never
 * filled (nothing to say).
 */
export type StoredMeasurements = Pick<
  SnapshotActiveSessionPayload["exerciseLogs"][number]["setLogs"][number],
  | "loadKg"
  | "addedLoadKg"
  | "assistedLoadKg"
  | "reps"
  | "durationSeconds"
  | "distanceM"
  | "speedKmh"
  | "inclinePct"
>;

/** The wire key each measured cell writes, and the column it is stored in. */
export const WIRE_KEYS = {
  load: "loadKg",
  addedLoad: "addedLoadKg",
  assistedLoad: "assistedLoadKg",
  reps: "reps",
  duration: "durationSeconds",
  distance: "distanceM",
  speed: "speedKmh",
  incline: "inclinePct",
} as const;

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
 * A field the user left blank is never sent as zero: a zero would record
 * "lifted nothing" where the lifter said nothing. Where the set already holds a
 * value for it and the row shows the cell blank, the blank is sent as `null`,
 * which clears that value (the lifter emptied the cell and saved). Otherwise
 * the field is left out: an operation is a partial update, and there is
 * nothing to clear, or nothing the lifter asked to clear.
 */
function measurementsFrom(
  entry: SetEntry,
  {
    unit,
    variant,
    bodyweightKg,
    stored,
    blank = [],
  }: Pick<SetContext, "unit" | "variant" | "bodyweightKg" | "stored" | "blank">,
): Record<string, unknown> {
  const payload: Record<string, unknown> = {};

  // Effort is no cell of the row: how a set felt is filed by `editSetFeel`.
  for (const field of variant.fields.filter(isMeasured)) {
    const value = entry[field];
    if (value === null) {
      const key = WIRE_KEYS[field];
      if (stored[key] !== null && blank.includes(field)) payload[key] = null;
      continue;
    }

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
 * Corrects a set already recorded. Never clears `completed` — taking a tick back
 * is `uncompleteSet`, and removing a set is what `removeSet` is for.
 *
 * Returns false without enqueuing when the row holds nothing to say. The
 * operation schema rejects an edit that names no field, so this would throw;
 * refusing quietly is right because there is no user-visible act to report.
 *
 * An absent field means "leave this alone"; a cell the lifter emptied on a
 * stored value is sent as `null`, which clears it (`measurementsFrom`).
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
 * Takes a tick back: the set goes back to not done, and its completion time
 * with it. What was typed stays in the row, so ticking it again records the same
 * numbers unless the lifter changes them.
 *
 * An explicit, ledgered correction like any other edit, so a mistaken tick is
 * undone by a new operation and no recorded one is rewritten.
 */
export async function uncompleteSet(
  db: OfflineDb,
  input: Pick<SetContext, "sessionId"> & { setLogId: string },
): Promise<void> {
  await enqueueOperation(db, {
    operation: {
      operationId: newOperationId(),
      kind: "edit_set",
      entityId: input.setLogId,
      payload: { completed: false },
    },
    queueGroup: sessionQueueGroup(input.sessionId),
  });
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

type RemovedSet = {
  id: string;
  setNumber: number;
  isWarmup: boolean;
  side: SetSide;
  completed: boolean;
  completedAt: string | null;
  loadKg: string | null;
  addedLoadKg: string | null;
  assistedLoadKg: string | null;
  bodyweightKg: string | null;
  reps: number | null;
  durationSeconds: number | null;
  distanceM: string | null;
  speedKmh: string | null;
  inclinePct: string | null;
  rir: number | null;
  rpe: string | null;
  effortScale: "rir" | "rpe" | null;
  entryUnit: "lb" | "kg" | null;
};

/** A numeric column's text as the number the wire takes; absent when unset. */
function numberOrAbsent(text: string | null): number | undefined {
  if (text === null) return undefined;
  const value = Number(text);
  return Number.isFinite(value) ? value : undefined;
}

/**
 * Puts back sets that were just removed, as `add_set` operations carrying what
 * the rows held: the same ids, so anything still referring to them lines up, and
 * a completed set comes back completed with its numbers and time.
 *
 * Queued behind the removal, so it applies after it — whether the removal has
 * reached the server or is still waiting beside it. The ids are free again once
 * the removal has applied, and the projection drops an `add_set` whose id is
 * still present, so an undo that outruns its removal is harmless.
 *
 * Effort and unit ride along only where they are consistent: the wire refuses a
 * rating without its scale and a unit without a load.
 */
export async function restoreSets(
  db: OfflineDb,
  input: Pick<SetContext, "sessionId"> & {
    exerciseLogId: string;
    sets: readonly RemovedSet[];
  },
): Promise<void> {
  await enqueueOperations(
    db,
    input.sets.map((set) => {
      const loads = {
        loadKg: numberOrAbsent(set.loadKg),
        addedLoadKg: numberOrAbsent(set.addedLoadKg),
        assistedLoadKg: numberOrAbsent(set.assistedLoadKg),
      };
      const hasLoad = Object.values(loads).some((value) => value !== undefined);
      const siblingSetLogId =
        input.sets.length === 2
          ? input.sets.find((other) => other.id !== set.id)?.id
          : undefined;
      const values = {
        ...loads,
        bodyweightKg: numberOrAbsent(set.bodyweightKg),
        reps: set.reps ?? undefined,
        durationSeconds: set.durationSeconds ?? undefined,
        distanceM: numberOrAbsent(set.distanceM),
        speedKmh: numberOrAbsent(set.speedKmh),
        inclinePct: numberOrAbsent(set.inclinePct),
        ...(set.effortScale === "rir" && set.rir !== null
          ? { rir: set.rir, effortScale: "rir" as const }
          : {}),
        ...(set.effortScale === "rpe" && set.rpe !== null
          ? { rpe: numberOrAbsent(set.rpe), effortScale: "rpe" as const }
          : {}),
        ...(hasLoad && set.entryUnit !== null ? { entryUnit: set.entryUnit } : {}),
      };

      return {
        operation: {
          operationId: newOperationId(),
          kind: "add_set",
          entityId: set.id,
          payload: {
            exerciseLogId: input.exerciseLogId,
            setNumber: set.setNumber,
            ...(set.isWarmup ? { isWarmup: true } : {}),
            ...(set.side === "both" ? {} : { side: set.side }),
            ...(siblingSetLogId === undefined ? {} : { siblingSetLogId }),
            ...(set.completed && set.completedAt !== null
              ? { completed: true, completedAt: set.completedAt }
              : {}),
            ...Object.fromEntries(
              Object.entries(values).filter(([, value]) => value !== undefined),
            ),
          },
        },
        queueGroup: sessionQueueGroup(input.sessionId),
      } as const;
    }),
  );
}
