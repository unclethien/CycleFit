import type { PendingOp } from "@/lib/offline/db";
import { dayDate } from "@/lib/cycles/describe";
import {
  entryUnitFor,
  formatLoad,
  fromKilograms,
  type EntryUnit,
} from "@/lib/workouts/load-units";
import { summarizeSetMeasurements } from "@/lib/workouts/set-summary";
import type { WorkoutSnapshotPayload } from "@/lib/workouts/snapshot";

/**
 * A queued change said as a line of the logbook, for the screen that asks
 * whether it is safe to throw away.
 *
 * "Set 2 of Bench Press · 60 kg × 8" is a thing a person can weigh; the
 * operation's kind and its JSON are not. Names and set numbers come from what is
 * already on this phone, the cached snapshot and the other queued changes, so
 * the recovery screen never waits on a network, and a change whose names are not
 * held (a cleared cache, a session this device never saw start) still says what
 * it carries instead of failing or guessing.
 */

type SetPlace = { exerciseLogId: string; setNumber: number; side: string | null };

export type OperationLookup = {
  /** Exercise names by exercise id. */
  names: ReadonlyMap<string, string>;
  /** The exercise each exercise log is of. */
  logs: ReadonlyMap<string, string>;
  /** Where each set log sits: which exercise log, and which number. */
  sets: ReadonlyMap<string, SetPlace>;
  /**
   * The unit a load is shown in when the change does not carry its own; null
   * until the snapshot has been read, and when this phone holds none.
   */
  unit: EntryUnit | null;
};

export const EMPTY_LOOKUP: OperationLookup = {
  names: new Map(),
  logs: new Map(),
  sets: new Map(),
  unit: null,
};

/** What `summarizeSetMeasurements` says for a set with nothing recorded. */
const NOTHING_RECORDED = "\u2014";

const RATING_KEYS = new Set(["rir", "rpe", "effortScale"]);

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : {};
}

function number(source: Record<string, unknown>, key: string): number | null {
  const value = source[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function text(source: Record<string, unknown>, key: string): string | null {
  const value = source[key];
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

/** An `edit_set` that carries only a rating: the Hard, Right or Easy tap. */
export function isRatingOnly(payload: unknown): boolean {
  if (typeof payload !== "object" || payload === null) return false;
  const keys = Object.keys(payload);
  return keys.length > 0 && keys.every((key) => RATING_KEYS.has(key));
}

/**
 * What this phone knows about the sets and exercises the changes name.
 *
 * Read from the cached workout and from the queue itself: a workout whose start
 * is still queued has no row in the snapshot, but its start change carries the
 * whole tree of sets, and a set added since carries its own place.
 */
export function buildLookup(
  snapshot: WorkoutSnapshotPayload | null,
  ops: readonly PendingOp[],
): OperationLookup {
  const names = new Map<string, string>();
  const logs = new Map<string, string>();
  const sets = new Map<string, SetPlace>();

  for (const row of snapshot?.exerciseNames ?? []) names.set(row.id, row.name);

  for (const log of snapshot?.activeSession?.exerciseLogs ?? []) {
    logs.set(log.id, log.exerciseId);
    for (const set of log.setLogs) {
      sets.set(set.id, {
        exerciseLogId: log.id,
        setNumber: set.setNumber,
        side: set.side,
      });
    }
  }

  for (const op of ops) {
    const payload = record(op.payload);
    if (op.kind === "start_session" && Array.isArray(payload.exerciseLogs)) {
      for (const raw of payload.exerciseLogs) {
        const log = record(raw);
        const logId = text(log, "id");
        const exerciseId = text(log, "exerciseId");
        if (logId === null) continue;
        if (exerciseId !== null) logs.set(logId, exerciseId);
        if (!Array.isArray(log.setLogs)) continue;
        for (const rawSet of log.setLogs) {
          const set = record(rawSet);
          const setId = text(set, "id");
          const setNumber = number(set, "setNumber");
          if (setId !== null && setNumber !== null)
            sets.set(setId, {
              exerciseLogId: logId,
              setNumber,
              side: text(set, "side"),
            });
        }
      }
    }
    if (op.kind === "add_set") {
      const exerciseLogId = text(payload, "exerciseLogId");
      const setNumber = number(payload, "setNumber");
      if (exerciseLogId !== null && setNumber !== null)
        sets.set(op.entityId, {
          exerciseLogId,
          setNumber,
          side: text(payload, "side"),
        });
    }
  }

  return {
    names,
    logs,
    sets,
    unit: snapshot === null ? null : entryUnitFor(snapshot.preferences.unitSystem),
  };
}

function exerciseName(
  lookup: OperationLookup,
  exerciseId: string | null,
): string | null {
  return exerciseId === null ? null : (lookup.names.get(exerciseId) ?? null);
}

function nameOfLog(
  lookup: OperationLookup,
  exerciseLogId: string | null,
): string | null {
  return exerciseLogId === null
    ? null
    : exerciseName(lookup, lookup.logs.get(exerciseLogId) ?? null);
}

/** `set 2 of Bench Press`, or as much of it as this phone knows. */
function setPhrase(
  lookup: OperationLookup,
  setId: string,
  side?: string | null,
): string {
  const place = lookup.sets.get(setId);
  if (place === undefined) return "a set";
  const which = side ?? place.side;
  const sided = which === "left" || which === "right" ? ` (${which})` : "";
  const name = nameOfLog(lookup, place.exerciseLogId);
  return name === null
    ? `set ${String(place.setNumber)}${sided}`
    : `set ${String(place.setNumber)}${sided} of ${name}`;
}

function capital(sentence: string): string {
  return sentence.charAt(0).toUpperCase() + sentence.slice(1);
}

/** A measurement the payload carries as a number, in the text form a recorded set holds. */
function measured(source: Record<string, unknown>, key: string): string | null {
  const value = number(source, key);
  return value === null ? null : String(value);
}

/**
 * The measurements a change carries, said the way every other screen says a set.
 *
 * The payload is the same set in the units the column stores (kilograms), so it
 * is read as a recorded set and handed to the app's one set formatter rather
 * than worded a second time. The unit is the one the lifter typed it in, else
 * the account's; with neither known yet the loads are left out, because a figure
 * in the wrong unit is worse than none (the JSON is still behind the disclosure).
 */
function measurements(
  payload: Record<string, unknown>,
  fallback: EntryUnit | null,
): string[] {
  const entry = text(payload, "entryUnit");
  const unit: EntryUnit | null = entry === "kg" || entry === "lb" ? entry : fallback;
  const side = text(payload, "side");
  const scale = text(payload, "effortScale");
  const known = (key: string): string | null =>
    unit === null ? null : measured(payload, key);

  const summary = summarizeSetMeasurements(
    {
      side: side === "left" || side === "right" ? side : "both",
      isWarmup: false,
      loadKg: known("loadKg"),
      addedLoadKg: known("addedLoadKg"),
      assistedLoadKg: known("assistedLoadKg"),
      bodyweightKg: known("bodyweightKg"),
      reps: number(payload, "reps"),
      durationSeconds: number(payload, "durationSeconds"),
      distanceM: measured(payload, "distanceM"),
      speedKmh: measured(payload, "speedKmh"),
      inclinePct: measured(payload, "inclinePct"),
      rir: number(payload, "rir"),
      rpe: measured(payload, "rpe"),
      effortScale: scale === "rir" || scale === "rpe" ? scale : null,
    },
    unit ?? "kg",
  );
  return summary === NOTHING_RECORDED ? [] : [summary];
}

function joined(head: string, parts: readonly string[]): string {
  return [head, ...parts].join(" · ");
}

/** The change as one line of what it holds; never the operation's name or its JSON. */
export function summarizeOperation(op: PendingOp, lookup: OperationLookup): string {
  const payload = record(op.payload);
  const values = measurements(payload, lookup.unit);

  switch (op.kind) {
    case "complete_set":
      return joined(
        capital(setPhrase(lookup, op.entityId, text(payload, "side"))),
        values,
      );
    case "add_set":
      return joined(
        `Added ${setPhrase(lookup, op.entityId, text(payload, "side"))}`,
        values,
      );
    case "edit_set": {
      const phrase = setPhrase(lookup, op.entityId);
      if (payload.completed === false) return `Took ${phrase} back as not done`;
      if (isRatingOnly(op.payload)) return joined(`How ${phrase} felt`, values);
      return joined(`Change to ${phrase}`, values);
    }
    case "remove_set":
      return `Removed ${setPhrase(lookup, op.entityId)}`;
    case "substitute_exercise": {
      const from = nameOfLog(lookup, op.entityId);
      const to = exerciseName(lookup, text(payload, "exerciseId"));
      const head =
        from !== null && to !== null
          ? `Swapped ${from} for ${to}`
          : to !== null
            ? `Swapped an exercise for ${to}`
            : from !== null
              ? `Swapped ${from}`
              : "Swapped an exercise";
      const reason = text(payload, "reason");
      return reason === null ? head : joined(head, [reason]);
    }
    case "flag_pain": {
      const name = nameOfLog(lookup, op.entityId);
      const on = name === null ? "an exercise" : name;
      return payload.painFlag === false
        ? `Cleared the pain flag on ${on}`
        : `Flagged pain on ${on}`;
    }
    case "start_session": {
      const logCount = Array.isArray(payload.exerciseLogs)
        ? payload.exerciseLogs.length
        : null;
      const setCount = Array.isArray(payload.exerciseLogs)
        ? payload.exerciseLogs.reduce<number>((total, raw) => {
            const sets = record(raw).setLogs;
            return total + (Array.isArray(sets) ? sets.length : 0);
          }, 0)
        : null;
      return logCount === null || setCount === null
        ? "Started the workout"
        : joined("Started the workout", [
            `${String(logCount)} ${logCount === 1 ? "exercise" : "exercises"}`,
            `${String(setCount)} ${setCount === 1 ? "set" : "sets"}`,
          ]);
    }
    case "finish_session":
      return "Finished the workout";
    case "abandon_session":
      return "Ended the workout early";
    case "checkin": {
      const date = text(payload, "date");
      const parts: string[] = [];
      const energy = number(payload, "energy");
      if (energy !== null) parts.push(`energy ${String(energy)} of 5`);
      const soreness = number(payload, "soreness");
      if (soreness !== null) parts.push(`soreness ${String(soreness)} of 5`);
      const sleep = number(payload, "sleepQuality");
      if (sleep !== null) parts.push(`sleep ${String(sleep)} of 5`);
      const weight = number(payload, "bodyweightKg");
      if (weight !== null && lookup.unit !== null)
        parts.push(`${formatLoad(fromKilograms(weight, lookup.unit))} ${lookup.unit}`);
      // The day as the rest of the app says it, and the raw text when it will not read.
      const day = date === null ? "" : dayDate(date, 0);
      return joined(
        date === null ? "Check-in" : `Check-in for ${day === "" ? date : day}`,
        parts,
      );
    }
    default:
      return "A change to this workout";
  }
}
