import { uuidv7 } from "uuidv7";

import type { OperationOf, WorkoutOperation } from "@/lib/workouts/operations";

/**
 * Minimal valid operations for queue and engine tests.
 *
 * Deliberately free of any server import, unlike `workout-plan.ts`: these run in
 * the jsdom project against IndexedDB, where a Drizzle import would drag in a
 * database client that has nothing to connect to.
 *
 * Every builder takes its ids so a test can fix them. That matters more here than
 * usual — half of what these tests prove is about ORDER, and an assertion over
 * generated ids reads as noise while an assertion over `"first"`/`"second"` reads
 * as the property under test.
 */

export function completeSet(input?: {
  operationId?: string;
  setLogId?: string;
  reps?: number;
  completedAt?: string;
}): OperationOf<"complete_set"> {
  return {
    operationId: input?.operationId ?? uuidv7(),
    kind: "complete_set",
    entityId: input?.setLogId ?? uuidv7(),
    payload: {
      completedAt: input?.completedAt ?? "2026-08-25T17:05:00.000Z",
      reps: input?.reps ?? 8,
      loadKg: 60,
    },
  };
}

export function editSet(input?: {
  operationId?: string;
  setLogId?: string;
  reps?: number;
}): OperationOf<"edit_set"> {
  return {
    operationId: input?.operationId ?? uuidv7(),
    kind: "edit_set",
    entityId: input?.setLogId ?? uuidv7(),
    payload: { reps: input?.reps ?? 10 },
  };
}

export function checkin(input?: {
  operationId?: string;
  checkinId?: string;
  date?: string;
  energy?: number;
}): OperationOf<"checkin"> {
  return {
    operationId: input?.operationId ?? uuidv7(),
    kind: "checkin",
    entityId: input?.checkinId ?? uuidv7(),
    payload: {
      date: input?.date ?? "2026-08-25",
      energy: input?.energy ?? 4,
    },
  };
}

export function finishSession(input?: {
  operationId?: string;
  sessionId?: string;
}): OperationOf<"finish_session"> {
  return {
    operationId: input?.operationId ?? uuidv7(),
    kind: "finish_session",
    entityId: input?.sessionId ?? uuidv7(),
    payload: { completedAt: "2026-08-25T18:00:00.000Z" },
  };
}

/** A well-formed operation carrying a payload the schema rejects. */
export function overweightSet(): WorkoutOperation {
  return {
    operationId: uuidv7(),
    kind: "complete_set",
    entityId: uuidv7(),
    // `numeric(6,2)` tops out at 9999.99; the schema refuses the rest so the
    // server never has to answer a numeric overflow with a 500.
    payload: { completedAt: "2026-08-25T17:05:00.000Z", loadKg: 100_000 },
  };
}

/** A planned start with one exercise and one set, as a phone queues it. */
export function startSession(input?: {
  operationId?: string;
  sessionId?: string;
  startedAt?: string;
  repeat?: boolean;
}): OperationOf<"start_session"> {
  return {
    operationId: input?.operationId ?? uuidv7(),
    kind: "start_session",
    entityId: input?.sessionId ?? uuidv7(),
    payload: {
      cycleId: uuidv7(),
      workoutDayId: uuidv7(),
      planRevision: 1,
      plannedFor: "2026-08-25",
      startedAt: input?.startedAt ?? "2026-08-25T17:00:00.000Z",
      ...(input?.repeat ? { repeat: true as const } : {}),
      exerciseLogs: [
        {
          id: uuidv7(),
          plannedExerciseId: uuidv7(),
          exerciseId: uuidv7(),
          position: 0,
          setLogs: [{ id: uuidv7(), setNumber: 1 }],
        },
      ],
    },
  };
}
