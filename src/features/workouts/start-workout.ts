"use client";

import {
  materializeFreestyleSession,
  materializeSession,
  type FreestylePick,
  type MaterializedSession,
} from "@/lib/workouts/materialize-session";
import { enqueueOperation } from "@/lib/offline/queue";
import { newOperationId } from "@/lib/offline/uuid";
import type { OfflineDb } from "@/lib/offline/db";
import type {
  SnapshotTodayPlanPayload,
  WorkoutSnapshotPayload,
} from "@/lib/workouts/snapshot";
import { readPreparationFacts } from "@/lib/workouts/workout-preparation";
import {
  selectTimeBudgetVariant,
  timeBudgetInputFromContext,
  timeBudgetMatchesSelection,
  type TimeBudgetVariant,
} from "@/domain/workouts/time-budget-variant";

/**
 * The shorter version could not be re-derived from what would actually be sent.
 *
 * Thrown BEFORE anything is queued, so the workout is simply not started: the
 * alternative is a session the user performs and the server then refuses
 * forever, which is the one outcome offline logging must never produce.
 */
export class TimeBudgetPreflightError extends Error {
  override readonly name = "TimeBudgetPreflightError";
  constructor() {
    super("This shorter version can't be verified on this device. Use Start.");
  }
}

/**
 * A workout's queue group is its session id.
 *
 * OFFLINE_SYNC.md §6 drains FIFO within a group, and every operation in a
 * workout targets rows the `start_session` tree created — so they have to leave
 * in the order they were made, and behind the operation that created what they
 * refer to.
 */
export function sessionQueueGroup(sessionId: string): string {
  return `session:${sessionId}`;
}

/**
 * Begins a workout: durable on disk first, then sent (§4).
 *
 * One write, and deliberately not two. The obvious second — caching the new
 * session into the snapshot so the logger can render it offline — is the merge
 * §2 forbids, and it loses the workout: a refresh landing before the queue
 * drains reads `activeSession: null` from a server that has not seen this
 * operation yet, and overwrites it. The queue is the durable record until the
 * drain removes it, and `resolveActiveSession` reads the two together.
 */
export async function startWorkout(
  db: OfflineDb,
  plan: SnapshotTodayPlanPayload,
  options: {
    now?: Date;
    timezone?: string;
    /** Read only for `laterality`, which decides one row per set or a left/right pair. */
    exerciseNames?: WorkoutSnapshotPayload["exerciseNames"];
    /** The day was already finished and this is a deliberate second go at it. */
    repeat?: boolean;
    /** An accepted shorter version of this same plan; absent starts the whole day. */
    timeBudget?: {
      selection: TimeBudgetVariant;
      budgetMinutes: number;
      proof: string;
    };
  } = {},
): Promise<string> {
  if (plan.completedSessionId)
    throw new Error("This workout has already been completed.");
  const session = materializeSession(plan, {
    now: options.now ?? new Date(),
    exerciseNames: options.exerciseNames ?? [],
    // The zone the workout happened in, snapshotted rather than read back from
    // the profile later: a session logged while travelling belongs to where it
    // was performed.
    timezone: options.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
    ...(options.timeBudget ? { timeBudget: options.timeBudget } : {}),
    ...(options.repeat ? { repeat: true } : {}),
  });

  if (options.timeBudget) assertVariantSurvivesMaterialization(session.payload);

  return enqueueStart(db, session);
}

/**
 * Begins a workout the user assembled themselves, with no plan day behind it.
 *
 * The same durable-first, one-write rule as `startWorkout`: the exercises are
 * picked from the list on the phone, so this works from a cold launch in
 * airplane mode. Throws before queueing anything when the picks cannot make a
 * workout (none, or more than a workout holds).
 */
export async function startFreestyleWorkout(
  db: OfflineDb,
  picks: readonly FreestylePick[],
  options: { now?: Date; timezone?: string } = {},
): Promise<string> {
  const session = materializeFreestyleSession(picks, {
    now: options.now ?? new Date(),
    timezone: options.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
  });

  return enqueueStart(db, session);
}

/** Queues a materialized start under its session's group and names the session. */
async function enqueueStart(
  db: OfflineDb,
  session: MaterializedSession,
): Promise<string> {
  await enqueueOperation(db, {
    operation: {
      operationId: newOperationId(),
      kind: "start_session",
      entityId: session.sessionId,
      payload: session.payload,
    },
    queueGroup: sessionQueueGroup(session.sessionId),
  });

  return session.sessionId;
}

/**
 * Re-derives the shorter version from the payload that is about to be queued.
 *
 * The preview is drawn from the cached plan; the server judges the materialized
 * context. Those are two different objects, and any drift between them — a
 * laterality the device did not know, a slot ordering that only agrees by
 * accident — would otherwise surface as a permanent conflict on a workout the
 * user had already performed. Running the SAME input builder the server runs,
 * against the same bytes the server will read, moves that failure from "after
 * the gym" to "before anything is queued".
 */
function assertVariantSurvivesMaterialization(
  payload: MaterializedSession["payload"],
): void {
  const context = payload.startContext;
  if (!context || context.version !== 2) throw new TimeBudgetPreflightError();

  const facts = readPreparationFacts(context.timeBudget.proof);
  if (!facts) throw new TimeBudgetPreflightError();

  let selection;
  try {
    selection = selectTimeBudgetVariant(timeBudgetInputFromContext(context, facts));
  } catch {
    throw new TimeBudgetPreflightError();
  }
  if (
    selection.status !== "variant" ||
    !timeBudgetMatchesSelection(context.timeBudget, context.acceptedSlotIds, selection)
  )
    throw new TimeBudgetPreflightError();
}
