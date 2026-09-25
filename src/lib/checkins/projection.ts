import type { PendingOp, PendingOpStatus } from "@/lib/offline/db";
import { CHECKIN_QUEUE_GROUP, toOperation } from "@/lib/offline/queue";
import type { OperationOf } from "@/lib/workouts/operations";

import type { CheckinRead } from "./contract";

/**
 * What this device believes one day's check-in holds (docs/OFFLINE_SYNC.md §2).
 *
 * Two inputs, and neither alone is the answer. The server's read says what was
 * stored when it was asked; the queue holds check-ins this device has made that
 * the server may not have yet. The projection lays the second over the first in
 * `seq` order with the operation's own patch semantics — an absent field leaves
 * the answer standing, an explicit null clears it, a value replaces it — which
 * is exactly what `upsertCheckin` will do when those operations arrive.
 *
 * Every field comes out in one of three states, and the whole point is that
 * they are not collapsed:
 *
 * - `value` — something is recorded or queued.
 * - `empty` — known to be blank: the server said so, or a queued null clears it.
 * - `unknown` — nothing could be loaded and nothing queued says. An editor must
 *   not show this as blank, because a blank it then saves is a write over an
 *   answer the device simply never saw.
 *
 * Pure, and browser-safe. No durable cache: the baseline lives only in the query
 * client's memory, so a device offline with no read has `unknown` fields, not
 * yesterday's.
 */

/** The five things a check-in records, in the order a form shows them. */
export const CHECKIN_FIELDS = [
  "energy",
  "soreness",
  "sleepQuality",
  "notes",
  "bodyweightKg",
] as const;

export type CheckinField = (typeof CHECKIN_FIELDS)[number];

export type CheckinFieldValues = {
  energy: number;
  soreness: number;
  sleepQuality: number;
  notes: string;
  bodyweightKg: number;
};

export type FieldAnswer<T> =
  { kind: "unknown" } | { kind: "empty" } | { kind: "value"; value: T };

type CheckinAnswerMap = {
  [F in CheckinField]: FieldAnswer<CheckinFieldValues[F]>;
};

/**
 * A server answer, with what it was asked for.
 *
 * `requestedAt` is a stamp from `checkinClock`, taken when the request began —
 * not when it answered. It is only ever compared with other stamps from the same
 * clock, and "began after the operation left the queue" is the one ordering
 * that proves the answer includes (or rightly lacks) that operation.
 */
export type CheckinBaseline = {
  ownerId: string;
  date: string;
  requestedAt: number;
  read: CheckinRead;
};

/**
 * A check-in operation for this date that was in the queue and is not any more.
 *
 * It either reached the server or was discarded, and the queue cannot say which.
 * A baseline requested before `goneAt` therefore cannot say what the fields it
 * touched hold now; one requested after it can.
 */
export type DepartedCheckinOp = {
  opId: string;
  fields: readonly CheckinField[];
  /** A `checkinClock` stamp from the first queue read that no longer held it. */
  goneAt: number;
};

export type CheckinProjectionInput = {
  ownerId: string;
  date: string;
  /** Ignored unless it names the same owner and date. */
  baseline: CheckinBaseline | null;
  /** The device's queue rows; ignored unless they are this owner's queue. */
  queue: { ownerId: string; ops: readonly PendingOp[] } | null;
  departed?: readonly DepartedCheckinOp[];
};

export type ProjectedCheckinField<T> = {
  /** The server's answer, or `unknown`. Never includes queued work. */
  confirmed: FieldAnswer<T>;
  /** `confirmed` with every queued operation for the date applied in order. */
  projected: FieldAnswer<T>;
  /**
   * The most urgent status among the queued operations touching this field —
   * `failed`, then `sending`, then `pending`, the precedence `deriveSyncStatus`
   * uses — or null when none does. A failed value is still projected, because
   * it is what the device will send if the person retries, but it is never
   * confirmed.
   */
  queued: PendingOpStatus | null;
};

export type ProjectedCheckinOp = {
  opId: string;
  seq: number;
  status: PendingOpStatus;
  /**
   * Pending behind a parked check-in. Every check-in shares one queue group and
   * a failure halts the group, so this will not send until that one is retried
   * or discarded — even when the failure belongs to another day.
   */
  blockedByFailure: boolean;
  lastError: string | null;
  fields: CheckinField[];
};

export type CheckinProjection = {
  ownerId: string;
  date: string;
  /** Whether a server answer for this owner and date was used. */
  baseline: "loaded" | "missing";
  fields: {
    [F in CheckinField]: ProjectedCheckinField<CheckinFieldValues[F]>;
  };
  /** This date's queued check-ins, oldest first. */
  ops: ProjectedCheckinOp[];
};

type CheckinPayload = OperationOf<"checkin">["payload"];

const STATUS_RANK: Record<PendingOpStatus, number> = {
  pending: 1,
  sending: 2,
  failed: 3,
};

const UNKNOWN = { kind: "unknown" } as const;
const EMPTY = { kind: "empty" } as const;

function answer<T>(value: T | null): FieldAnswer<T> {
  return value === null ? EMPTY : { kind: "value", value };
}

function allUnknown(): CheckinAnswerMap {
  return {
    energy: UNKNOWN,
    soreness: UNKNOWN,
    sleepQuality: UNKNOWN,
    notes: UNKNOWN,
    bodyweightKg: UNKNOWN,
  };
}

/**
 * The server's answer as field states. A day with no check-in row is every
 * recovery question known-empty — the server was asked and has nothing.
 */
function fromRead(read: CheckinRead): CheckinAnswerMap {
  return {
    energy: answer(read.checkin?.energy ?? null),
    soreness: answer(read.checkin?.soreness ?? null),
    sleepQuality: answer(read.checkin?.sleepQuality ?? null),
    notes: answer(read.checkin?.notes ?? null),
    bodyweightKg: answer(read.bodyweightKg),
  };
}

/**
 * The fields a check-in payload answers — by presence, never truthiness, so a
 * deliberate null counts and an omission does not. Weight cannot be null on the
 * wire, so for it presence is the whole story.
 */
export function touchedCheckinFields(payload: CheckinPayload): CheckinField[] {
  return CHECKIN_FIELDS.filter((field) => payload[field] !== undefined);
}

/** A queue row as the check-in it carries, or null when it is not one. */
export function checkinPayloadOf(op: PendingOp): CheckinPayload | null {
  if (op.kind !== "checkin") return null;
  try {
    const operation = toOperation(op);
    return operation.kind === "checkin" ? operation.payload : null;
  } catch {
    // A row this build cannot parse would be refused by the server too: the
    // drain parks it as failed and the recovery sheet shows it. Guessing which
    // fields it meant would be worse than leaving them to the baseline.
    return null;
  }
}

function sameAnswer<T>(a: FieldAnswer<T>, b: FieldAnswer<T>): boolean {
  if (a.kind !== b.kind) return false;
  return a.kind !== "value" || Object.is(a.value, (b as { value: T }).value);
}

export function projectCheckin(input: CheckinProjectionInput): CheckinProjection {
  const { ownerId, date } = input;

  const baseline =
    input.baseline &&
    input.baseline.ownerId === ownerId &&
    input.baseline.date === date &&
    input.baseline.read.date === date
      ? input.baseline
      : null;

  const confirmed = baseline ? fromRead(baseline.read) : allUnknown();

  // A baseline requested before a departure is silent about what that
  // operation did, so those fields drop back to unknown until a later read.
  if (baseline) {
    for (const gone of input.departed ?? []) {
      if (baseline.requestedAt >= gone.goneAt) continue;
      for (const field of gone.fields) confirmed[field] = UNKNOWN;
    }
  }

  const rows =
    input.queue && input.queue.ownerId === ownerId
      ? [...input.queue.ops].sort((a, b) => a.seq - b.seq)
      : [];

  const projected: CheckinAnswerMap = { ...confirmed };
  const queued: Record<CheckinField, PendingOpStatus | null> = {
    energy: null,
    soreness: null,
    sleepQuality: null,
    notes: null,
    bodyweightKg: null,
  };
  const ops: ProjectedCheckinOp[] = [];
  let groupHalted = false;

  for (const row of rows) {
    const inCheckinGroup = row.queueGroup === CHECKIN_QUEUE_GROUP;
    const blockedByFailure = inCheckinGroup && groupHalted && row.status !== "failed";
    if (inCheckinGroup && row.status === "failed") groupHalted = true;

    const payload = checkinPayloadOf(row);
    if (!payload || payload.date !== date) continue;

    const fields = touchedCheckinFields(payload);
    for (const field of fields) {
      const current = queued[field];
      if (current === null || STATUS_RANK[row.status] > STATUS_RANK[current]) {
        queued[field] = row.status;
      }
    }

    if (payload.energy !== undefined) projected.energy = answer(payload.energy);
    if (payload.soreness !== undefined) projected.soreness = answer(payload.soreness);
    if (payload.sleepQuality !== undefined) {
      projected.sleepQuality = answer(payload.sleepQuality);
    }
    if (payload.notes !== undefined) projected.notes = answer(payload.notes);
    if (payload.bodyweightKg !== undefined) {
      projected.bodyweightKg = answer(payload.bodyweightKg);
    }

    ops.push({
      opId: row.opId,
      seq: row.seq,
      status: row.status,
      blockedByFailure,
      lastError: row.lastError,
      fields,
    });
  }

  return {
    ownerId,
    date,
    baseline: baseline ? "loaded" : "missing",
    fields: {
      energy: field("energy"),
      soreness: field("soreness"),
      sleepQuality: field("sleepQuality"),
      notes: field("notes"),
      bodyweightKg: field("bodyweightKg"),
    },
    ops,
  };

  function field<F extends CheckinField>(
    name: F,
  ): ProjectedCheckinField<CheckinFieldValues[F]> {
    return {
      confirmed: confirmed[name] as FieldAnswer<CheckinFieldValues[F]>,
      projected: projected[name] as FieldAnswer<CheckinFieldValues[F]>,
      queued: queued[name],
    };
  }
}

/**
 * An editor's working copy of one day's check-in.
 *
 * `edited` is the set of fields the person has changed since the draft began.
 * Nothing a read or the queue says replaces those — the person's own typing is
 * the newest thing there is — and they are the only fields a partial save has
 * any business sending.
 */
export type CheckinDraft = {
  ownerId: string;
  date: string;
  fields: CheckinAnswerMap;
  edited: ReadonlySet<CheckinField>;
};

/** A draft that knows nothing yet: every field `unknown`, nothing edited. */
export function emptyCheckinDraft(ownerId: string, date: string): CheckinDraft {
  return { ownerId, date, fields: allUnknown(), edited: new Set() };
}

/** The person set `field`; from now on the projection leaves it alone. */
export function editCheckinDraft<F extends CheckinField>(
  draft: CheckinDraft,
  field: F,
  value: FieldAnswer<CheckinFieldValues[F]>,
): CheckinDraft {
  return {
    ...draft,
    fields: { ...draft.fields, [field]: value },
    edited: new Set([...draft.edited, field]),
  };
}

/**
 * Brings every field the person has not edited up to the projection.
 *
 * Refuses — returning the draft itself — a projection for another owner or
 * another date: an answer that arrives after the editor moved on describes a
 * day, or a person, the editor is no longer showing. Also returns the draft
 * itself when nothing would change, so a caller merging during render settles
 * after one pass instead of setting state forever.
 */
export function mergeCheckinDraft(
  draft: CheckinDraft,
  projection: CheckinProjection,
): CheckinDraft {
  if (projection.ownerId !== draft.ownerId || projection.date !== draft.date) {
    return draft;
  }

  let fields: CheckinAnswerMap | null = null;
  for (const name of CHECKIN_FIELDS) {
    if (draft.edited.has(name)) continue;
    const next = projection.fields[name].projected;
    if (sameAnswer<unknown>(draft.fields[name], next)) continue;
    fields ??= { ...draft.fields };
    (fields as Record<CheckinField, FieldAnswer<unknown>>)[name] = next;
  }

  return fields === null ? draft : { ...draft, fields };
}
