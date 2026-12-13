import { z } from "zod";
import { exerciseTargetSnapshotSchema } from "@/domain/workouts/exercise-target-snapshot";
import { sessionStartContextSchema } from "@/domain/workouts/session-start-context";
import { isValidTimeZone } from "@/lib/profile/timezone";

/**
 * The offline queue's wire contract (docs/OFFLINE_SYNC.md §2, §7).
 *
 * One schema for both ends: the queue builds these objects on the phone and the
 * Route Handler re-validates the same shape server-side
 * (FRONTEND_DATA_ARCHITECTURE.md §6 — the client copy is a convenience for the
 * person typing, never the check that matters).
 *
 * Deliberately free of `server-only` and of any Drizzle import, for the same
 * reason as the exercise schemas: this module is bundled into the browser, and
 * a schema reaching for `pgEnum` would drag `drizzle-orm/pg-core` in with it.
 * The enum tuples below are pinned against the real Postgres enums by a unit
 * test, so the two cannot drift apart silently.
 *
 * Unknown keys are stripped rather than rejected. A queued operation can
 * outlive the deploy that created it (OFFLINE_SYNC.md §11), and a rolled-back
 * server meeting a payload from a slightly newer client should apply the fields
 * it understands — parking a real set of logged work as permanently failed is
 * the worse failure.
 */

/** The ten mutations the queue can carry, in `client_operation_kind` order. */
export const OPERATION_KINDS = [
  "start_session",
  "complete_set",
  "edit_set",
  "add_set",
  "remove_set",
  "substitute_exercise",
  "finish_session",
  "checkin",
  "flag_pain",
  "abandon_session",
] as const;

export type OperationKind = (typeof OPERATION_KINDS)[number];

/** Unilateral work is two rows sharing a set number (DATA_MODEL.md). */
export const SET_SIDES = ["both", "left", "right"] as const;

/** What the user typed, so their own numbers read back unchanged. */
export const ENTRY_UNITS = ["lb", "kg"] as const;

/** Which effort scale was recorded — RIR and RPE are never conflated. */
export const EFFORT_SCALES = ["rir", "rpe"] as const;

/**
 * The error code of the 409 a second start of a finished plan day gets when it
 * did not say `repeat`. The phone keys its way out on this and not on the
 * message: the only exit that keeps the workout is to send the same start again
 * with the flag, and nothing else about a refused start allows that.
 */
export const REPEAT_NOT_CONFIRMED_CODE = "repeat_not_confirmed";

/**
 * The error code of the 409 a start gets when this person already has a workout
 * open, usually on another device. The phone keys its recovery on this and not
 * on the message: the start and every set queued behind it have nowhere to go
 * until the person chooses between the open workout and this one.
 */
export const SESSION_ALREADY_ACTIVE_CODE = "session_already_active";

/**
 * Bounds that match the column precisions in DATA_MODEL.md.
 *
 * Without them a load of 100000 reaches `numeric(6,2)` and Postgres raises a
 * numeric overflow, which surfaces as a 500 — and OFFLINE_SYNC.md §6 maps a 5xx
 * to "retry forever". A bad number has to be a 4xx the first time it is seen.
 */
const MAX_NUMERIC_6_2 = 9999.99;
const MAX_NUMERIC_5_2 = 999.99;
const MAX_NUMERIC_8_2 = 999999.99;
const MAX_NUMERIC_4_1 = 999.9;

/** Guards against one request materializing an unbounded number of rows. */
export const MAX_EXERCISE_LOGS_PER_SESSION = 40;
export const MAX_SET_LOGS_PER_EXERCISE = 40;
/** The highest number a set row may carry; one exercise holds far fewer rows. */
export const MAX_SET_NUMBER = 100;

const uuid = z.uuid();
const instant = z.iso.datetime({ offset: true });
/**
 * A real calendar day, spelled exactly `YYYY-MM-DD`, that Postgres can store.
 *
 * `z.iso.date()` already refuses 2026-02-30 and a missing zero; the floor is
 * Postgres's, not the calendar's. Its `date` type has no year zero, so
 * `0000-01-01` would parse here and then fail in the database as a 500 — the
 * same retry-forever trap as an overflowing number above, and worse for a
 * check-in, whose one shared queue group would stall behind it. Refused here,
 * the operation is never queued, a row an older build queued is parked when
 * the drain reads it, and the server answers 400. String comparison is exact
 * for this one fixed-width spelling.
 *
 * Exported because the check-in read route validates its path with the same
 * rule (src/lib/checkins/contract.ts).
 */
export const localDateSchema = z.iso
  .date()
  .refine((date) => date >= "0001-01-01", { message: "That is not a date." });
const localDate = localDateSchema;
const noteText = z.string().trim().max(2000);
const shortNote = z.string().trim().max(500);
/** Energy, soreness and sleep quality are all recorded on the same 1-5 scale. */
const fivePointScale = z.int().min(1).max(5);

const nonNegative = (max: number) => z.number().min(0).max(max);

/**
 * The measurements a set row can carry. Wide and almost entirely optional
 * because one row has to describe a barbell squat, a plank and a treadmill
 * interval; which fields a given modality requires is domain validation, not
 * a property of the wire format (DATA_MODEL.md fixes that division).
 */
const setMeasurements = z.object({
  loadKg: nonNegative(MAX_NUMERIC_6_2).optional(),
  addedLoadKg: nonNegative(MAX_NUMERIC_6_2).optional(),
  assistedLoadKg: nonNegative(MAX_NUMERIC_6_2).optional(),
  bodyweightKg: nonNegative(MAX_NUMERIC_5_2).optional(),
  reps: z.int().min(0).max(10_000).optional(),
  durationSeconds: z.int().min(0).max(86_400).optional(),
  distanceM: nonNegative(MAX_NUMERIC_8_2).optional(),
  speedKmh: nonNegative(MAX_NUMERIC_5_2).optional(),
  inclinePct: z.number().min(-MAX_NUMERIC_4_1).max(MAX_NUMERIC_4_1).optional(),
  rir: z.int().min(0).max(30).optional(),
  rpe: z.number().min(0).max(10).optional(),
  effortScale: z.enum(EFFORT_SCALES).optional(),
  entryUnit: z.enum(ENTRY_UNITS).optional(),
});

export type SetMeasurements = z.infer<typeof setMeasurements>;

/**
 * Each measurement's own rule, so a set row can say at the cell that a value
 * is outside what a set holds before it builds an operation the queue would
 * refuse. One source for the limits: the row reads them from here.
 */
export const setMeasurementShape = setMeasurements.shape;

/**
 * The measurements a correction to a stored set may carry, where `null` means
 * "clear the stored value" and absence keeps its meaning: leave it alone.
 *
 * Only `complete_set` and `edit_set` take it, because only they update a row
 * that already holds numbers: a lifter who empties a weight and saves has said
 * the set had none, and the record must say so. Effort and unit are not
 * clearable here; they keep their own rules (a scale switch clears the other
 * scale, a unit rides with a load). A client that predates this never sends a
 * null, so its queued operations parse and apply exactly as before.
 */
const clearableSetMeasurements = setMeasurements.extend({
  loadKg: nonNegative(MAX_NUMERIC_6_2).nullable().optional(),
  addedLoadKg: nonNegative(MAX_NUMERIC_6_2).nullable().optional(),
  assistedLoadKg: nonNegative(MAX_NUMERIC_6_2).nullable().optional(),
  bodyweightKg: nonNegative(MAX_NUMERIC_5_2).nullable().optional(),
  reps: z.int().min(0).max(10_000).nullable().optional(),
  durationSeconds: z.int().min(0).max(86_400).nullable().optional(),
  distanceM: nonNegative(MAX_NUMERIC_8_2).nullable().optional(),
  speedKmh: nonNegative(MAX_NUMERIC_5_2).nullable().optional(),
  inclinePct: z
    .number()
    .min(-MAX_NUMERIC_4_1)
    .max(MAX_NUMERIC_4_1)
    .nullable()
    .optional(),
});

export type SetMeasurementCorrection = z.infer<typeof clearableSetMeasurements>;

/**
 * Whether a correction leaves the set with no load: it clears a load and names
 * none. The unit a load was typed in then describes nothing and goes with it,
 * so no export shows "kg" beside an empty weight. A row has one load column
 * for its variant, so clearing the one named clears the set's load.
 */
export function clearsLoad(payload: SetMeasurementCorrection): boolean {
  const loads = [payload.loadKg, payload.addedLoadKg, payload.assistedLoadKg];
  return loads.includes(null) && loads.every((value) => value == null);
}

/** A set row as the client materializes it when the workout begins. */
const plannedSetLog = setMeasurements.extend({
  id: uuid,
  setNumber: z.int().min(1).max(MAX_SET_NUMBER),
  isWarmup: z.boolean().optional(),
  side: z.enum(SET_SIDES).optional(),
  completed: z.boolean().optional(),
  completedAt: instant.optional(),
});

const plannedExerciseLog = z.object({
  targetSnapshot: exerciseTargetSnapshotSchema.optional(),
  id: uuid,
  /** Null for an exercise added mid-workout that no plan row describes. */
  plannedExerciseId: uuid.nullish(),
  exerciseId: uuid,
  position: z.int().min(0).max(200),
  notes: noteText.optional(),
  setLogs: z.array(plannedSetLog).max(MAX_SET_LOGS_PER_EXERCISE),
});

/**
 * Starting a workout carries the whole materialized session tree.
 *
 * The client mints every id in it (DATA_MODEL.md "Conventions") because a
 * session begun in airplane mode has to reference ids it already holds — the
 * server cannot expand a plan and hand ids back to a phone with no network, and
 * every later operation in the session targets these same ids.
 */
const startSessionPayload = z
  .object({
    startContext: sessionStartContextSchema.optional(),
    cycleId: uuid.nullish(),
    /** Copied from the original cached plan; replay must never invent provenance. */
    planRevision: z.int().min(0).max(2_147_483_647).optional(),
    plannedFor: localDate.optional(),
    /** Null marks an ad-hoc workout that no planned day describes. */
    workoutDayId: uuid.nullish(),
    /**
     * Said by "Start another": this plan day was already finished on the
     * current plan and the person means to do it again. Without it a second
     * start of a finished day is refused, so an out-of-date screen cannot
     * create a duplicate by accident. Additive: a client that predates it
     * never sends it, and a server that predates it ignores it.
     */
    repeat: z.literal(true).optional(),
    startedAt: instant,
    /**
     * The zone the workout was performed in. A name this runtime cannot read is
     * dropped rather than refused: a queued start must never be stranded over
     * metadata, and the server dates the session in the profile's zone instead.
     */
    timezone: z.preprocess(
      (zone) =>
        typeof zone === "string" && !isValidTimeZone(zone.trim()) ? undefined : zone,
      z.string().trim().max(64).optional(),
    ),
    energy: fivePointScale.optional(),
    soreness: fivePointScale.optional(),
    notes: noteText.optional(),
    exerciseLogs: z.array(plannedExerciseLog).max(MAX_EXERCISE_LOGS_PER_SESSION),
  })
  .superRefine((payload, ctx) => {
    const context = payload.startContext;
    if (!context) return;
    const accepted = new Set(context.acceptedSlotIds);
    for (const slot of context.baseSlots) {
      if (!accepted.has(slot.id)) continue;
      const log = payload.exerciseLogs.find((log) => log.id === slot.exerciseLogId);
      if (
        !log?.targetSnapshot ||
        log.targetSnapshot.exerciseId !== slot.exerciseId ||
        log.targetSnapshot.plannedExerciseId !== slot.id
      )
        ctx.addIssue({
          code: "custom",
          path: ["exerciseLogs"],
          message: "Frozen accepted slots require their original captured targets.",
        });
    }
    if (context.version !== 2) return;
    // A shorter version logs the accepted work and nothing else. An extra row
    // for a deferred slot would be a performance nobody performed; a missing
    // one would be a slot the user agreed to do with nowhere to record it.
    if (payload.exerciseLogs.length !== context.acceptedSlotIds.length)
      ctx.addIssue({
        code: "custom",
        path: ["exerciseLogs"],
        message: "A shorter workout logs exactly the work it accepted.",
      });
    if (
      payload.exerciseLogs.some(
        (log) =>
          log.plannedExerciseId != null &&
          context.baseSlots.some((slot) => slot.id === log.plannedExerciseId) &&
          !accepted.has(log.plannedExerciseId),
      )
    )
      ctx.addIssue({
        code: "custom",
        path: ["exerciseLogs"],
        message: "Deferred work cannot carry a logged exercise.",
      });
  });

const completeSetPayload = clearableSetMeasurements.extend({
  completedAt: instant,
  isWarmup: z.boolean().optional(),
  side: z.enum(SET_SIDES).optional(),
});

/**
 * An edit changes measurements, or takes a tick back with `completed: false`.
 *
 * The one thing an edit can say about completion is "not done after all": an
 * untick is an explicit user act recorded like any other correction, and it
 * clears `completedAt` with `completed` so a set never claims a time it was not
 * done at. A set is made done only by `complete_set`, and removing one is what
 * `remove_set` is for. The field is additive: a client that predates it never
 * sends it, and a server that predates it strips it as an unknown key.
 *
 * A measurement may be `null`, which clears what the set holds; see
 * `clearableSetMeasurements`.
 *
 * An edit naming no field at all is rejected rather than applied as a no-op:
 * the ledger would record a write that did nothing, and `UPDATE ... SET` with
 * no assignments is not a statement. An untick that also names a completion
 * time contradicts itself and is rejected for the same reason.
 */
const editSetPayload = clearableSetMeasurements
  .extend({
    isWarmup: z.boolean().optional(),
    side: z.enum(SET_SIDES).optional(),
    completedAt: instant.optional(),
    completed: z.literal(false).optional(),
  })
  .refine((payload) => Object.values(payload).some((value) => value !== undefined), {
    message: "An edit must change at least one field.",
  })
  .refine(
    (payload) => payload.completed !== false || payload.completedAt === undefined,
    {
      message: "A set taken back as not done cannot also name when it was done.",
    },
  );

const addSetPayload = setMeasurements.extend({
  exerciseLogId: uuid,
  setNumber: z.int().min(1).max(MAX_SET_NUMBER),
  /** The other row in a unilateral logical set, absent on bilateral/old ops. */
  siblingSetLogId: uuid.optional(),
  isWarmup: z.boolean().optional(),
  side: z.enum(SET_SIDES).optional(),
  completed: z.boolean().optional(),
  completedAt: instant.optional(),
});

/** Nothing to say beyond which set: the id is in the envelope. */
const removeSetPayload = z.object({
  /** Lets either queued removal project the whole unilateral logical set. */
  siblingSetLogId: uuid.optional(),
});

const substituteExercisePayload = z.object({
  /** What is actually being performed instead. */
  exerciseId: uuid,
  reason: shortNote.optional(),
  /**
   * When the lifter swapped, stamped on the device at the tap like a set's
   * `completedAt`, so the two are read off one clock and a set ticked before
   * the swap can be told from one ticked after it. The server pulls a time
   * ahead of its own back to now, as it does a tick's. Additive: a client that
   * predates it never sends it and the server stamps its own now, and a server
   * that predates it strips it as an unknown key.
   */
  substitutedAt: instant.optional(),
});

const finishSessionPayload = z.object({
  completedAt: instant,
  notes: noteText.optional(),
  energy: fivePointScale.optional(),
  soreness: fivePointScale.optional(),
});

const abandonSessionPayload = z.object({
  completedAt: instant,
});

/**
 * A day's check-in, as a patch rather than a whole form.
 *
 * The recovery fields distinguish three things, because a check-in is edited
 * from more than one place and a weigh-in answers none of its questions:
 *
 * - **Absent** — not asked. The stored answer stands. The bodyweight sheet
 *   sends a date and a weight and nothing else, and it must not erase the
 *   morning's energy, soreness, sleep and note.
 * - **Null** — deliberately cleared. "Actually I'm not sore." Reaches exactly
 *   the field that carried it.
 * - **A value** — replaces that field.
 *
 * Old queued payloads only ever express the first and third, so they parse to
 * the same canonical shape and hash they always did; they simply no longer
 * erase what they did not mention.
 */
const checkinPayload = z.object({
  /** The user's local date; one check-in per calendar day. */
  date: localDate,
  energy: fivePointScale.nullish(),
  soreness: fivePointScale.nullish(),
  sleepQuality: fivePointScale.nullish(),
  /**
   * Optional bodyweight, in kilograms, recorded alongside the check-in.
   *
   * Carried on this operation rather than on one of its own because it is
   * measured at the same moment and by the same form, and a separate operation
   * could be accepted while the check-in beside it was parked. It lands in
   * `bodyweight_entries`, not `daily_checkins` — the two have different
   * lifetimes and the weight series is read on its own.
   *
   * Optional but never nullable: absent means "not weighed today", and there is
   * no way to say "weighed as nothing". Deleting a reading is not something any
   * client can currently ask for, so the wire format does not pretend it is.
   */
  bodyweightKg: nonNegative(MAX_NUMERIC_5_2).optional(),
  notes: noteText.nullish(),
});

const flagPainPayload = z.object({
  painFlag: z.boolean(),
  note: shortNote.optional(),
});

const envelope = <K extends OperationKind, P extends z.ZodType>(kind: K, payload: P) =>
  z.object({
    /** UUIDv7 minted on the device before any network call (§3). */
    operationId: uuid,
    kind: z.literal(kind),
    /** The row the operation targets; see `client_operations.entity_id`. */
    entityId: uuid,
    payload,
  });

export const workoutOperationSchema = z.discriminatedUnion("kind", [
  envelope("start_session", startSessionPayload),
  envelope("complete_set", completeSetPayload),
  envelope("edit_set", editSetPayload),
  envelope("add_set", addSetPayload),
  envelope("remove_set", removeSetPayload),
  envelope("substitute_exercise", substituteExercisePayload),
  envelope("finish_session", finishSessionPayload),
  envelope("checkin", checkinPayload),
  envelope("flag_pain", flagPainPayload),
  envelope("abandon_session", abandonSessionPayload),
]);

export type WorkoutOperation = z.infer<typeof workoutOperationSchema>;
export type StartSessionOperation = Extract<
  WorkoutOperation,
  { kind: "start_session" }
>;
export type OperationOf<K extends OperationKind> = Extract<
  WorkoutOperation,
  { kind: K }
>;

/**
 * What a Route Handler answers, and what the ledger stores in `result` so a
 * replay can answer identically without re-applying anything.
 */
export type OperationResult = {
  kind: OperationKind;
  entityId: string;
  /** Server wall-clock, distinct from the client's own timestamps (§11). */
  appliedAt: string;
  detail: Record<string, unknown>;
};
