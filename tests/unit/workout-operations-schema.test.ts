import { describe, expect, it } from "vitest";

import {
  ENTRY_UNITS,
  EFFORT_SCALES,
  MAX_EXERCISE_LOGS_PER_SESSION,
  MAX_SET_NUMBER,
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

describe("the zone a started workout names", () => {
  const withZone = (timezone: unknown) => {
    const operation = operationFor("start_session") as {
      payload: Record<string, unknown>;
    };
    return { ...operation, payload: { ...operation.payload, timezone } };
  };
  const zoneOf = (timezone: unknown): unknown => {
    const parsed = workoutOperationSchema.safeParse(withZone(timezone));
    expect(parsed.success).toBe(true);
    return parsed.success && parsed.data.kind === "start_session"
      ? parsed.data.payload.timezone
      : "unreachable";
  };

  it("keeps a zone this runtime can read", () => {
    expect(zoneOf("Pacific/Auckland")).toBe("Pacific/Auckland");
    expect(zoneOf("  America/Chicago ")).toBe("America/Chicago");
  });

  it("drops one it cannot, so the queued start is still accepted", () => {
    expect(zoneOf("Not/A_Zone")).toBeUndefined();
    expect(zoneOf("")).toBeUndefined();
  });

  it("still refuses something that is not text at all", () => {
    expect(workoutOperationSchema.safeParse(withZone(42)).success).toBe(false);
  });
});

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
  it("accepts a start that says it repeats a finished day, and leaves it absent otherwise", () => {
    const start = (extra: Record<string, unknown>) =>
      workoutOperationSchema.safeParse({
        operationId: OPERATION_ID,
        kind: "start_session",
        entityId: SESSION_ID,
        payload: { startedAt: "2026-08-25T18:00:00Z", exerciseLogs: [], ...extra },
      });

    const flagged = start({ repeat: true });
    expect(flagged.success).toBe(true);
    expect(flagged.data?.payload).toMatchObject({ repeat: true });
    expect(start({}).data?.payload).not.toHaveProperty("repeat");
    // Only the flag's presence means something; "false" would be a second
    // spelling of the absent case for the server to keep straight.
    expect(start({ repeat: false }).success).toBe(false);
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

  it.each(["0000-01-01", "0000-12-31"])(
    "rejects the day %s, which Postgres's date type cannot hold",
    (date) => {
      // Accepted, this is a 500 from the insert, retried forever — and for a
      // check-in it stalls the one queue group every later check-in shares.
      expect(
        workoutOperationSchema.safeParse({
          operationId: OPERATION_ID,
          kind: "checkin",
          entityId: SESSION_ID,
          payload: { date },
        }).success,
      ).toBe(false);
      expect(
        workoutOperationSchema.safeParse({
          operationId: OPERATION_ID,
          kind: "start_session",
          entityId: SESSION_ID,
          payload: {
            startedAt: "2026-08-25T18:00:00Z",
            exerciseLogs: [],
            plannedFor: date,
          },
        }).success,
      ).toBe(false);
    },
  );

  it("accepts the first and last days Postgres's date type shares with the calendar", () => {
    for (const date of ["0001-01-01", "9999-12-31"]) {
      expect(
        workoutOperationSchema.safeParse({
          operationId: OPERATION_ID,
          kind: "checkin",
          entityId: SESSION_ID,
          payload: { date },
        }).success,
      ).toBe(true);
    }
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

describe("taking a recorded set back", () => {
  const untick = (payload: unknown) =>
    workoutOperationSchema.safeParse({
      operationId: OPERATION_ID,
      kind: "edit_set",
      entityId: SET_LOG_ID,
      payload,
    });

  it("is an edit that says the set is no longer completed", () => {
    const result = untick({ completed: false });

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.payload).toEqual({ completed: false });
  });

  it("can only ever say false: completing is its own operation", () => {
    expect(untick({ completed: true }).success).toBe(false);
  });

  it("cannot also carry a completion time", () => {
    expect(
      untick({ completed: false, completedAt: "2026-08-29T15:20:00.000Z" }).success,
    ).toBe(false);
  });

  it("may carry measurements alongside", () => {
    expect(untick({ completed: false, reps: 9 }).success).toBe(true);
  });
});

describe("clearing a recorded measurement", () => {
  const parse = (kind: "edit_set" | "complete_set" | "add_set", payload: unknown) =>
    workoutOperationSchema.safeParse({
      operationId: OPERATION_ID,
      kind,
      entityId: SET_LOG_ID,
      payload,
    });

  it("lets an edit say null to clear a stored load or reps", () => {
    const result = parse("edit_set", { loadKg: null, reps: null });

    expect(result.success).toBe(true);
    if (!result.success) return;
    // Kept as null, not dropped: null clears, absence keeps.
    expect(result.data.payload).toEqual({ loadKg: null, reps: null });
  });

  it("counts a clear as a change, so an edit that only clears is accepted", () => {
    expect(parse("edit_set", { loadKg: null }).success).toBe(true);
  });

  it("lets a tick say null for a field emptied after an untick", () => {
    const result = parse("complete_set", {
      completedAt: "2026-08-29T15:20:00.000Z",
      loadKg: null,
      reps: 8,
    });

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.payload).toMatchObject({ loadKg: null, reps: 8 });
  });

  it("clears every measurement a set row shows", () => {
    const result = parse("edit_set", {
      loadKg: null,
      addedLoadKg: null,
      assistedLoadKg: null,
      bodyweightKg: null,
      reps: null,
      durationSeconds: null,
      distanceM: null,
      speedKmh: null,
      inclinePct: null,
    });

    expect(result.success).toBe(true);
  });

  it("leaves an older queued edit with no null exactly as it was", () => {
    const result = parse("edit_set", { loadKg: 62.5, entryUnit: "kg", reps: 8 });

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.data.payload).toEqual({ loadKg: 62.5, entryUnit: "kg", reps: 8 });
    expect("addedLoadKg" in result.data.payload).toBe(false);
  });

  it("never clears an effort or a unit, which keep their own rules", () => {
    expect(parse("edit_set", { rir: null }).success).toBe(false);
    expect(parse("edit_set", { entryUnit: null }).success).toBe(false);
  });

  it("is not something an added set can say: it has nothing stored to clear", () => {
    expect(
      parse("add_set", {
        exerciseLogId: SESSION_ID,
        setNumber: 1,
        loadKg: null,
      }).success,
    ).toBe(false);
  });
});

describe("the set number an added set may ask for", () => {
  const add = (setNumber: number) =>
    workoutOperationSchema.safeParse({
      operationId: OPERATION_ID,
      kind: "add_set",
      entityId: SET_LOG_ID,
      payload: { exerciseLogId: EXERCISE_LOG_ID, setNumber },
    });

  it("stops at the bound the server renumbers against", () => {
    expect(add(MAX_SET_NUMBER).success).toBe(true);
    expect(add(MAX_SET_NUMBER + 1).success).toBe(false);
    expect(add(0).success).toBe(false);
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

describe("check-in patch semantics", () => {
  const checkin = (payload: unknown) => ({
    operationId: OPERATION_ID,
    kind: "checkin",
    entityId: SESSION_ID,
    payload,
  });

  it("leaves an unanswered recovery field absent rather than null", () => {
    const result = workoutOperationSchema.safeParse(
      checkin({ date: "2026-08-25", bodyweightKg: 82.5 }),
    );

    expect(result.success).toBe(true);
    if (!result.success) return;
    // The applier distinguishes these three states, so the parser has to keep
    // them distinct: absent is a question this submission did not ask, and a
    // weigh-in asks none of them.
    expect(result.data.payload).not.toHaveProperty("energy");
    expect(result.data.payload).not.toHaveProperty("soreness");
    expect(result.data.payload).not.toHaveProperty("sleepQuality");
    expect(result.data.payload).not.toHaveProperty("notes");
  });

  it.each(["energy", "soreness", "sleepQuality", "notes"])(
    "carries an explicit null %s through as a deliberate clear",
    (field) => {
      const result = workoutOperationSchema.safeParse(
        checkin({ date: "2026-08-25", [field]: null }),
      );

      expect(result.success).toBe(true);
      if (!result.success) return;
      expect(result.data.payload).toHaveProperty(field, null);
    },
  );

  it("refuses a null bodyweight", () => {
    // Absent already means "not weighed". A nullable weight would be a
    // deletion this operation has no applier for.
    expect(
      workoutOperationSchema.safeParse(
        checkin({ date: "2026-08-25", bodyweightKg: null }),
      ).success,
    ).toBe(false);
  });

  it("still accepts a date-only check-in queued by an older client", () => {
    expect(
      workoutOperationSchema.safeParse(checkin({ date: "2026-08-25" })).success,
    ).toBe(true);
  });

  it("keeps a legacy sparse payload's canonical hash unchanged", () => {
    const queuedBeforeThisChange = { date: "2026-08-25", energy: 4 };
    const parsed = workoutOperationSchema.safeParse(checkin(queuedBeforeThisChange));

    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    // Nullable recovery fields must not materialize keys an old payload never
    // sent: the ledger would read the same operation id as a different payload
    // and flag a retry as tampering.
    expect(hashPayload(parsed.data.payload)).toBe(hashPayload(queuedBeforeThisChange));
  });
});

describe("the moment a swap was made", () => {
  const swap = (payload: Record<string, unknown>) =>
    workoutOperationSchema.safeParse({
      operationId: OPERATION_ID,
      kind: "substitute_exercise",
      entityId: EXERCISE_LOG_ID,
      payload: { exerciseId: EXERCISE_ID, ...payload },
    });

  it("carries the time the device stamped", () => {
    const parsed = swap({ substitutedAt: "2026-12-13T15:04:05.000Z" });

    expect(parsed.success).toBe(true);
    expect(parsed.data?.payload).toMatchObject({
      substitutedAt: "2026-12-13T15:04:05.000Z",
    });
  });

  it("still accepts a swap queued by a build that stamped none", () => {
    expect(swap({}).success).toBe(true);
  });

  it("refuses a moment that is not a time", () => {
    expect(swap({ substitutedAt: "after set two" }).success).toBe(false);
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
