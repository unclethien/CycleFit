import { describe, expect, it } from "vitest";

import {
  buildLookup,
  EMPTY_LOOKUP,
  summarizeOperation,
} from "@/features/workouts/failed-operation-summary";
import { dayDate } from "@/lib/cycles/describe";
import type { PendingOp } from "@/lib/offline/db";
import type { OperationKind } from "@/lib/workouts/operations";
import type { WorkoutSnapshotPayload } from "@/lib/workouts/snapshot";

/**
 * A parked change said as a line of the logbook: what a person weighs when
 * deciding whether it is safe to throw away. Never the operation's name, never
 * its JSON, and never a failure when the names are not on the phone.
 */

const BENCH = "ex-bench";
const ROW = "ex-row";
const BENCH_LOG = "log-bench";
const SET_2 = "set-2";

/** The fields `buildLookup` reads, and nothing else a snapshot carries. */
function snapshot(
  unitSystem: "imperial" | "metric" = "imperial",
): WorkoutSnapshotPayload {
  return {
    exerciseNames: [
      { id: BENCH, name: "Bench Press" },
      { id: ROW, name: "Barbell Row" },
    ],
    activeSession: {
      exerciseLogs: [
        {
          id: BENCH_LOG,
          exerciseId: BENCH,
          setLogs: [
            { id: "set-1", setNumber: 1, side: "both" },
            { id: SET_2, setNumber: 2, side: "both" },
          ],
        },
      ],
    },
    preferences: { unitSystem },
    // Cast: only the fields read above are present; the rest is not this test's concern.
  } as unknown as WorkoutSnapshotPayload;
}

function op(kind: OperationKind, entityId: string, payload: unknown): PendingOp {
  return {
    seq: 1,
    opId: `op-${kind}`,
    kind,
    entityId,
    queueGroup: "group",
    payload,
    createdAt: 0,
    status: "failed",
    attempts: 1,
    lastError: null,
    lastAttemptAt: null,
  };
}

const known = buildLookup(snapshot(), []);

describe("a logged set", () => {
  it("names the exercise, the set and the values in the unit it was typed in", () => {
    // 27.2155 kg is 60 lb.
    const text = summarizeOperation(
      op("complete_set", SET_2, { loadKg: 27.22, reps: 8, entryUnit: "lb" }),
      known,
    );
    expect(text).toBe("Set 2 of Bench Press · 8 reps · 60 lb");
  });

  it("falls back to the unit the lifter's profile uses when the change names none", () => {
    const metric = buildLookup(snapshot("metric"), []);
    expect(
      summarizeOperation(op("complete_set", SET_2, { loadKg: 60, reps: 8 }), metric),
    ).toBe("Set 2 of Bench Press · 8 reps · 60 kg");
  });

  it("says the side of a one-sided set", () => {
    expect(
      summarizeOperation(op("complete_set", SET_2, { reps: 10, side: "left" }), known),
    ).toBe("Set 2 (left) of Bench Press · 10 reps");
  });

  it("says a set as every other screen does: assisted loads with a minus, feel in the three words", () => {
    expect(
      summarizeOperation(
        op("complete_set", SET_2, {
          reps: 6,
          assistedLoadKg: 20,
          addedLoadKg: 5,
          rir: 0,
          entryUnit: "kg",
        }),
        known,
      ),
    ).toBe("Set 2 of Bench Press · 6 reps · +5 kg · \u221220 kg · Hard");
    expect(
      summarizeOperation(op("complete_set", SET_2, { reps: 6, rir: 4 }), known),
    ).toBe("Set 2 of Bench Press · 6 reps · Easy");
    // The scale the set was logged on makes no difference to the word.
    expect(
      summarizeOperation(
        op("complete_set", SET_2, { reps: 6, rpe: 8, effortScale: "rpe" }),
        known,
      ),
    ).toBe("Set 2 of Bench Press · 6 reps · Right");
    expect(
      summarizeOperation(op("complete_set", SET_2, { reps: 6, rir: 2 }), known),
    ).not.toMatch(/reserve|of 10/);
  });

  it("reads timed and distance work as the app does", () => {
    expect(
      summarizeOperation(
        op("complete_set", SET_2, { durationSeconds: 95, distanceM: 1500 }),
        known,
      ),
    ).toBe("Set 2 of Bench Press · 95s · 1500 m");
  });

  it("still says what it holds when this phone does not know the set", () => {
    expect(
      summarizeOperation(
        op("complete_set", "unknown", { loadKg: 100, reps: 5, entryUnit: "kg" }),
        EMPTY_LOOKUP,
      ),
    ).toBe("A set · 5 reps · 100 kg");
  });

  it("shows no unit it does not know: neither the lifter's nor the account's has been read", () => {
    const text = summarizeOperation(
      op("complete_set", "unknown", { loadKg: 60, reps: 5 }),
      EMPTY_LOOKUP,
    );
    expect(text).toBe("A set · 5 reps");
    // A phone with no snapshot at all is in the same position once it has looked.
    expect(buildLookup(null, []).unit).toBeNull();
  });

  it("is never the raw operation", () => {
    const text = summarizeOperation(
      op("complete_set", SET_2, {
        loadKg: 60,
        reps: 8,
        completedAt: "2026-10-21T10:00:00Z",
      }),
      known,
    );
    expect(text).not.toMatch(/[{}"_]|complete_set|completedAt|loadKg/);
  });
});

describe("the other changes", () => {
  it("tells a rating tap, an untick and a correction apart", () => {
    expect(summarizeOperation(op("edit_set", SET_2, { rir: 2 }), known)).toBe(
      "How set 2 of Bench Press felt · Right",
    );
    expect(summarizeOperation(op("edit_set", SET_2, { completed: false }), known)).toBe(
      "Took set 2 of Bench Press back as not done",
    );
    expect(summarizeOperation(op("edit_set", SET_2, { reps: 6 }), known)).toBe(
      "Change to set 2 of Bench Press · 6 reps",
    );
  });

  it("finds the place of a set that was added since, from the queue", () => {
    const added = op("add_set", "set-9", {
      exerciseLogId: BENCH_LOG,
      setNumber: 3,
      reps: 5,
    });
    const lookup = buildLookup(snapshot(), [added]);

    expect(summarizeOperation(added, lookup)).toBe(
      "Added set 3 of Bench Press · 5 reps",
    );
    expect(summarizeOperation(op("remove_set", "set-9", {}), lookup)).toBe(
      "Removed set 3 of Bench Press",
    );
  });

  it("reads the sets of a workout whose start is still queued", () => {
    const start = op("start_session", "session-1", {
      exerciseLogs: [
        {
          id: "log-row",
          exerciseId: ROW,
          setLogs: [{ id: "row-1", setNumber: 1, side: "both" }],
        },
      ],
    });
    const lookup = buildLookup(snapshot(), [start]);

    expect(summarizeOperation(op("complete_set", "row-1", { reps: 12 }), lookup)).toBe(
      "Set 1 of Barbell Row · 12 reps",
    );
    expect(summarizeOperation(start, lookup)).toBe(
      "Started the workout · 1 exercise · 1 set",
    );
  });

  it("names a swap and a pain flag by the exercises involved", () => {
    expect(
      summarizeOperation(
        op("substitute_exercise", BENCH_LOG, { exerciseId: ROW, reason: "Shoulder" }),
        known,
      ),
    ).toBe("Swapped Bench Press for Barbell Row · Shoulder");
    expect(
      summarizeOperation(op("flag_pain", BENCH_LOG, { painFlag: true }), known),
    ).toBe("Flagged pain on Bench Press");
    expect(
      summarizeOperation(op("flag_pain", BENCH_LOG, { painFlag: false }), known),
    ).toBe("Cleared the pain flag on Bench Press");
  });

  it("names the workout's ending, a check-in and a payload it cannot read", () => {
    expect(
      summarizeOperation(op("finish_session", "s", { completedAt: "x" }), known),
    ).toBe("Finished the workout");
    expect(summarizeOperation(op("abandon_session", "s", {}), known)).toBe(
      "Ended the workout early",
    );
    expect(
      summarizeOperation(
        op("checkin", "c", { date: "2026-10-21", energy: 4, sleepQuality: 3 }),
        known,
      ),
    ).toBe(`Check-in for ${dayDate("2026-10-21", 0)} · energy 4 of 5 · sleep 3 of 5`);
    // The day as the rest of the app says it, not the stored text.
    expect(dayDate("2026-10-21", 0)).not.toContain("2026-10-21");
    expect(dayDate("2026-10-21", 0)).not.toBe("");
    expect(summarizeOperation(op("complete_set", SET_2, null), known)).toBe(
      "Set 2 of Bench Press",
    );
    // A kind this build does not know yet is still a sentence, never the raw name.
    expect(summarizeOperation(op("future_kind" as OperationKind, "x", {}), known)).toBe(
      "A change to this workout",
    );
  });
});
