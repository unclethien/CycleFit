import { describe, expect, it } from "vitest";

import {
  ENTRY_UNITS,
  EFFORT_SCALES,
  MAX_EXERCISE_LOGS_PER_SESSION,
  OPERATION_KINDS,
  SET_SIDES,
  workoutOperationSchema,
} from "@/lib/workouts/operations";
import { clientOperationKind } from "@/server/db/schema/operations";
import { setLogEntryUnit, setLogSide } from "@/server/db/schema/workouts";
import { effortScale } from "@/server/db/schema/profile";
import { canonicalizeJson, hashPayload } from "@/server/workouts/payload-hash";

/**
 * The wire contract, checked without a database.
 *
 * Two distinct jobs. The tuples in the browser-bundled schema module cannot
 * import the Postgres enums (that would drag Drizzle into the client bundle),
 * so nothing but a test stops the two lists drifting apart — and a kind the
 * schema accepts but the enum rejects is a 500 on a real queued write.
 *
 * The rest is the boundary doing its job: rejecting numbers that a `numeric`
 * column would overflow, rejecting an edit that changes nothing, and hashing a
 * payload independently of key order.
 */

const SESSION_ID = "01936b3c-0000-7000-8000-000000000001";
const OPERATION_ID = "01936b3c-0000-7000-8000-000000000002";
const SET_LOG_ID = "01936b3c-0000-7000-8000-000000000003";
const EXERCISE_ID = "01936b3c-0000-7000-8000-000000000004";
const EXERCISE_LOG_ID = "01936b3c-0000-7000-8000-000000000005";

describe("enum tuples pinned against the Postgres enums", () => {
  it("carries exactly the ten operation kinds the ledger accepts", () => {
    expect([...OPERATION_KINDS]).toEqual([...clientOperationKind.enumValues]);
  });

  it("carries the same set sides, entry units and effort scales", () => {
    expect([...SET_SIDES]).toEqual([...setLogSide.enumValues]);
    expect([...ENTRY_UNITS]).toEqual([...setLogEntryUnit.enumValues]);
    expect([...EFFORT_SCALES]).toEqual([...effortScale.enumValues]);
  });

  it("accepts every kind it declares", () => {
    const parsed = OPERATION_KINDS.map(
      (kind) => workoutOperationSchema.safeParse(operationFor(kind)).success,
    );
    expect(parsed).toEqual(OPERATION_KINDS.map(() => true));
  });
});

describe("bounds that match the column precisions", () => {
  it.each([-1, 1.5, 2_147_483_648, null])(
    "rejects invalid planned revision %s",
    (planRevision) => {
      expect(
        workoutOperationSchema.safeParse({
          operationId: OPERATION_ID,
          kind: "start_session",
          entityId: SESSION_ID,
          payload: {
            startedAt: "2026-08-25T18:00:00Z",
            exerciseLogs: [],
            planRevision,
          },
        }).success,
      ).toBe(false);
    },
  );
  it("leaves legacy start provenance absent", () => {
    const parsed = workoutOperationSchema.parse({
      operationId: OPERATION_ID,
      kind: "start_session",
      entityId: SESSION_ID,
      payload: { startedAt: "2026-08-25T18:00:00Z", exerciseLogs: [] },
    });
    expect(parsed.payload).not.toHaveProperty("planRevision");
    expect(parsed.payload).not.toHaveProperty("plannedFor");
  });
  it("rejects a load a numeric(6,2) column could not hold", () => {
    const result = workoutOperationSchema.safeParse({
      operationId: OPERATION_ID,
      kind: "complete_set",
      entityId: SET_LOG_ID,
      payload: { completedAt: "2026-08-25T18:00:00Z", loadKg: 10_000 },
    });

    // Left unbounded this is a Postgres numeric overflow, which surfaces as a
    // 500 — and OFFLINE_SYNC.md §6 retries a 5xx forever.
    expect(result.success).toBe(false);
  });

  it("accepts the largest load that column can hold", () => {
    const result = workoutOperationSchema.safeParse({
      operationId: OPERATION_ID,
      kind: "complete_set",
      entityId: SET_LOG_ID,
      payload: { completedAt: "2026-08-25T18:00:00Z", loadKg: 9999.99 },
    });

    expect(result.success).toBe(true);
  });

  it("rejects an RPE above the scale", () => {
    const result = workoutOperationSchema.safeParse({
      operationId: OPERATION_ID,
      kind: "complete_set",
      entityId: SET_LOG_ID,
      payload: { completedAt: "2026-08-25T18:00:00Z", rpe: 11 },
    });

    expect(result.success).toBe(false);
  });

  it("refuses a session tree larger than any real workout", () => {
    const result = workoutOperationSchema.safeParse({
      operationId: OPERATION_ID,
      kind: "start_session",
      entityId: SESSION_ID,
      payload: {
        startedAt: "2026-08-25T18:00:00Z",
        exerciseLogs: Array.from(
          { length: MAX_EXERCISE_LOGS_PER_SESSION + 1 },
          (_unused, index) => ({
            id: EXERCISE_LOG_ID,
            exerciseId: EXERCISE_ID,
            position: index,
            setLogs: [],
          }),
        ),
      },
    });

    expect(result.success).toBe(false);
  });
});

describe("an edit that changes nothing", () => {
  it("is rejected rather than applied", () => {
    const result = workoutOperationSchema.safeParse({
      operationId: OPERATION_ID,
      kind: "edit_set",
      entityId: SET_LOG_ID,
      payload: {},
    });

    // An UPDATE with no assignments is not a statement, and a ledger row
    // recording a write that did nothing is worse than a 400.
    expect(result.success).toBe(false);
  });

  it("is accepted when one field is present", () => {
    const result = workoutOperationSchema.safeParse({
      operationId: OPERATION_ID,
      kind: "edit_set",
      entityId: SET_LOG_ID,
      payload: { reps: 9 },
    });

    expect(result.success).toBe(true);
  });
});

describe("unknown keys", () => {
  it("are stripped rather than rejected", () => {
    const result = workoutOperationSchema.safeParse({
      operationId: OPERATION_ID,
      kind: "flag_pain",
      entityId: EXERCISE_LOG_ID,
      payload: { painFlag: true, fieldFromANewerClient: "whatever" },
    });

    // A queued operation can outlive the deploy that created it
    // (OFFLINE_SYNC.md §11); parking real logged work as permanently failed
    // because of one unrecognised key is the worse failure.
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.payload).toEqual({ painFlag: true });
  });
});

describe("paired operation compatibility", () => {
  it("still parses add/remove operations queued before sibling metadata existed", () => {
    expect(workoutOperationSchema.safeParse(operationFor("add_set")).success).toBe(
      true,
    );
    expect(workoutOperationSchema.safeParse(operationFor("remove_set")).success).toBe(
      true,
    );
  });
});

describe("payload hashing", () => {
  it("is independent of key order", () => {
    expect(hashPayload({ reps: 8, loadKg: 60 })).toBe(
      hashPayload({ loadKg: 60, reps: 8 }),
    );
  });

  it("changes when a value changes", () => {
    expect(hashPayload({ reps: 8 })).not.toBe(hashPayload({ reps: 9 }));
  });

  it("keeps array order significant", () => {
    expect(hashPayload({ sets: [1, 2] })).not.toBe(hashPayload({ sets: [2, 1] }));
  });

  it("treats an absent key and an undefined one as the same payload", () => {
    expect(canonicalizeJson({ reps: 8, notes: undefined })).toBe(
      canonicalizeJson({ reps: 8 }),
    );
  });

  it("distinguishes null from absent", () => {
    expect(hashPayload({ notes: null })).not.toBe(hashPayload({}));
  });
});

/** A minimal valid operation of each kind. */
function operationFor(kind: (typeof OPERATION_KINDS)[number]): unknown {
  const base = { operationId: OPERATION_ID, kind };

  switch (kind) {
    case "start_session":
      return {
        ...base,
        entityId: SESSION_ID,
        payload: {
          startedAt: "2026-08-25T18:00:00Z",
          exerciseLogs: [
            {
              id: EXERCISE_LOG_ID,
              exerciseId: EXERCISE_ID,
              position: 0,
              setLogs: [{ id: SET_LOG_ID, setNumber: 1 }],
            },
          ],
        },
      };
    case "complete_set":
      return {
        ...base,
        entityId: SET_LOG_ID,
        payload: { completedAt: "2026-08-25T18:00:00Z", reps: 8, loadKg: 60 },
      };
    case "edit_set":
      return { ...base, entityId: SET_LOG_ID, payload: { reps: 9 } };
    case "add_set":
      return {
        ...base,
        entityId: SET_LOG_ID,
        payload: { exerciseLogId: EXERCISE_LOG_ID, setNumber: 4 },
      };
    case "remove_set":
      return { ...base, entityId: SET_LOG_ID, payload: {} };
    case "substitute_exercise":
      return {
        ...base,
        entityId: EXERCISE_LOG_ID,
        payload: { exerciseId: EXERCISE_ID },
      };
    case "finish_session":
      return {
        ...base,
        entityId: SESSION_ID,
        payload: { completedAt: "2026-08-25T19:00:00Z" },
      };
    case "checkin":
      return {
        ...base,
        entityId: SESSION_ID,
        payload: { date: "2026-08-25", energy: 4 },
      };
    case "flag_pain":
      return { ...base, entityId: EXERCISE_LOG_ID, payload: { painFlag: true } };
    case "abandon_session":
      return {
        ...base,
        entityId: SESSION_ID,
        payload: { completedAt: "2026-08-25T19:00:00Z" },
      };
  }
}
