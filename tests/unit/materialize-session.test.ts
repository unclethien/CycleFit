import { describe, expect, it } from "vitest";

import {
  materializeFreestyleSession,
  materializeSession,
  openingTargets,
  sessionSnapshotFrom,
  type FreestylePick,
} from "@/lib/workouts/materialize-session";
import {
  MAX_EXERCISE_LOGS_PER_SESSION,
  workoutOperationSchema,
} from "@/lib/workouts/operations";
import { sessionPlanFor } from "@/lib/workouts/planned-exercise";
import { newOperationId } from "@/lib/offline/uuid";
import type { SnapshotTodayPlanPayload } from "@/lib/workouts/snapshot";

const NOW = new Date("2026-08-29T15:00:00.000Z");

function plannedExercise(
  overrides: Partial<SnapshotTodayPlanPayload["plannedExercises"][number]> = {},
): SnapshotTodayPlanPayload["plannedExercises"][number] {
  return {
    id: newOperationId(),
    exerciseId: newOperationId(),
    position: 0,
    groupId: null,
    groupPosition: null,
    sets: 3,
    repMin: 5,
    repMax: 8,
    targetLoadKg: null,
    targetRir: null,
    targetRpe: null,
    targetDurationSeconds: null,
    targetDistanceM: null,
    targetAssistedLoadKg: null,
    restSeconds: 120,
    progressionStrategy: "linear",
    note: null,
    previousPerformance: null,
    prescription: null,
    ...overrides,
  };
}

function plan(
  exercises: SnapshotTodayPlanPayload["plannedExercises"],
): SnapshotTodayPlanPayload {
  return {
    cycleId: newOperationId(),
    cycleStartsOn: "2026-08-24",
    progress: { sessionsDone: 0, streakWeeks: 0 },
    date: "2026-08-29",
    dayOffset: 5,
    workoutDayId: newOperationId(),
    name: "Lower A",
    isRest: false,
    estimatedMinutes: 60,
    notes: null,
    groups: [],
    plannedExercises: exercises,
  };
}

describe("materializeSession", () => {
  it("copies original revision and date even when materializing on a later date", () => {
    const cached = { ...plan([plannedExercise()]), planRevision: 7 };
    const session = materializeSession(cached, {
      now: new Date("2026-09-01T15:00:00Z"),
      timezone: "UTC",
    });
    expect(session.payload).toMatchObject({
      planRevision: 7,
      plannedFor: "2026-08-29",
    });
    const parsed = workoutOperationSchema.parse({
      operationId: newOperationId(),
      kind: "start_session",
      entityId: session.sessionId,
      payload: session.payload,
    });
    expect(parsed.payload).toMatchObject({ planRevision: 7, plannedFor: "2026-08-29" });
  });

  it("marks the start as a repeat only when asked, and the schema keeps the mark", () => {
    const cached = plan([plannedExercise()]);
    const ordinary = materializeSession(cached, { now: NOW, timezone: "UTC" });
    const another = materializeSession(cached, {
      now: NOW,
      timezone: "UTC",
      repeat: true,
    });

    expect(ordinary.payload).not.toHaveProperty("repeat");
    expect(another.payload.repeat).toBe(true);
    const parsed = workoutOperationSchema.parse({
      operationId: newOperationId(),
      kind: "start_session",
      entityId: another.sessionId,
      payload: another.payload,
    });
    expect(parsed.payload).toMatchObject({ repeat: true });
  });

  it("does not infer baseline zero from a legacy cached plan", () => {
    const session = materializeSession(plan([]), { now: NOW, timezone: "UTC" });
    expect(session.payload).not.toHaveProperty("planRevision");
    expect(session.payload.plannedFor).toBe("2026-08-29");
  });
  it("materializes prescribed warm-up roles on both sides without recording targets", () => {
    const exercise = plannedExercise({
      sets: 2,
      plannedSets: {
        version: 1,
        items: [
          {
            setNumber: 1,
            role: "warmup",
            reps: 12,
            durationSeconds: null,
            tempo: null,
          },
          {
            setNumber: 2,
            role: "working",
            reps: 8,
            durationSeconds: null,
            tempo: "3010",
          },
        ],
      },
    });
    const { payload } = materializeSession(plan([exercise]), {
      now: NOW,
      timezone: "UTC",
      exerciseNames: [{ id: exercise.exerciseId, laterality: "unilateral" }],
    });
    const rows = payload.exerciseLogs[0]?.setLogs;
    expect(rows).toHaveLength(4);
    expect(rows?.map((row) => row.isWarmup ?? false)).toEqual([
      true,
      true,
      false,
      false,
    ]);
    expect(rows?.every((row) => !("reps" in row) && !("completed" in row))).toBe(true);
  });
  it("produces a payload the wire schema accepts", () => {
    const { sessionId, payload } = materializeSession(plan([plannedExercise()]), {
      now: NOW,
      timezone: "America/Chicago",
    });

    // The envelope is what actually reaches the queue, so validate that shape
    // rather than the payload alone.
    const parsed = workoutOperationSchema.safeParse({
      operationId: newOperationId(),
      kind: "start_session",
      entityId: sessionId,
      payload,
    });

    expect(parsed.success).toBe(true);
  });

  it("gives every planned exercise one empty set row per planned set", () => {
    const { payload } = materializeSession(plan([plannedExercise({ sets: 4 })]), {
      now: NOW,
      timezone: "America/Chicago",
    });

    const [log] = payload.exerciseLogs;
    expect(log?.setLogs).toHaveLength(4);
    expect(log?.setLogs.map((set) => set.setNumber)).toEqual([1, 2, 3, 4]);
  });

  it("leaves set rows uncompleted and carrying no measurements", () => {
    // An untouched set must not be indistinguishable from one performed exactly
    // at target, which is what prefilling the plan's numbers here would cause.
    const { payload } = materializeSession(
      plan([plannedExercise({ sets: 1, targetLoadKg: "60.00", repMin: 5, repMax: 5 })]),
      { now: NOW, timezone: "America/Chicago" },
    );

    const set = payload.exerciseLogs[0]?.setLogs[0];
    expect(set?.completed).toBeUndefined();
    expect(set?.completedAt).toBeUndefined();
    expect(set?.loadKg).toBeUndefined();
    expect(set?.reps).toBeUndefined();
  });

  it("still gives an exercise with no planned set count something to tap", () => {
    const { payload } = materializeSession(plan([plannedExercise({ sets: null })]), {
      now: NOW,
      timezone: "America/Chicago",
    });

    expect(payload.exerciseLogs[0]?.setLogs).toHaveLength(1);
  });

  it("orders exercise logs by the plan's position, not by array order", () => {
    const second = plannedExercise({ position: 1 });
    const first = plannedExercise({ position: 0 });

    const { payload } = materializeSession(plan([second, first]), {
      now: NOW,
      timezone: "America/Chicago",
    });

    expect(payload.exerciseLogs.map((log) => log.plannedExerciseId)).toEqual([
      first.id,
      second.id,
    ]);
  });

  it("mints a distinct id for every row, so later operations can target them", () => {
    const { sessionId, payload } = materializeSession(
      plan([plannedExercise({ sets: 2 }), plannedExercise({ sets: 2, position: 1 })]),
      { now: NOW, timezone: "America/Chicago" },
    );

    const ids = [
      sessionId,
      ...payload.exerciseLogs.flatMap((log) => [
        log.id,
        ...log.setLogs.map((set) => set.id),
      ]),
    ];

    expect(new Set(ids).size).toBe(ids.length);
  });

  it("keeps the plan's identity so the server can bind the session to the day", () => {
    const source = plan([plannedExercise()]);

    const { payload } = materializeSession(source, {
      now: NOW,
      timezone: "America/Chicago",
    });

    expect(payload.cycleId).toBe(source.cycleId);
    expect(payload.workoutDayId).toBe(source.workoutDayId);
    expect(payload.startedAt).toBe(NOW.toISOString());
    expect(payload.timezone).toBe("America/Chicago");
  });
});

/**
 * Unilateral sets (DATA_MODEL.md "Conventions").
 *
 * Two rows sharing a set number, never reps doubled into one — the asymmetry
 * between a strong side and a weak one is the thing a unilateral exercise
 * exists to reveal, and one row cannot hold it.
 */
describe("materializeSession — laterality", () => {
  const EXERCISE_ID = newOperationId();

  const unilateral = [{ id: EXERCISE_ID, laterality: "unilateral" }];

  it("splits every planned set into a left and a right row sharing its set number", () => {
    const { payload } = materializeSession(
      plan([plannedExercise({ exerciseId: EXERCISE_ID, sets: 3 })]),
      { now: NOW, timezone: "America/Chicago", exerciseNames: unilateral },
    );

    const sets = payload.exerciseLogs[0]?.setLogs ?? [];

    expect(sets).toHaveLength(6);
    expect(sets.map((set) => set.setNumber)).toEqual([1, 1, 2, 2, 3, 3]);
    expect(sets.map((set) => set.side)).toEqual([
      "left",
      "right",
      "left",
      "right",
      "left",
      "right",
    ]);
  });

  it("gives the two sides of one set distinct ids, so completing one does not complete both", () => {
    const { payload } = materializeSession(
      plan([plannedExercise({ exerciseId: EXERCISE_ID, sets: 2 })]),
      { now: NOW, timezone: "America/Chicago", exerciseNames: unilateral },
    );

    const ids = (payload.exerciseLogs[0]?.setLogs ?? []).map((set) => set.id);

    expect(new Set(ids).size).toBe(ids.length);
  });

  it("leaves a bilateral exercise one row per set, with no side field to mean nothing", () => {
    const { payload } = materializeSession(
      plan([plannedExercise({ exerciseId: EXERCISE_ID, sets: 3 })]),
      {
        now: NOW,
        timezone: "America/Chicago",
        exerciseNames: [{ id: EXERCISE_ID, laterality: "bilateral" }],
      },
    );

    const sets = payload.exerciseLogs[0]?.setLogs ?? [];

    expect(sets).toHaveLength(3);
    expect(sets.every((set) => set.side === undefined)).toBe(true);
  });

  it("materializes bilaterally when the snapshot predates the laterality field", () => {
    const { payload } = materializeSession(
      plan([plannedExercise({ exerciseId: EXERCISE_ID, sets: 3 })]),
      { now: NOW, timezone: "America/Chicago" },
    );

    expect(payload.exerciseLogs[0]?.setLogs).toHaveLength(3);
  });

  /**
   * The clamp is against the ROW budget, not the planned-set count. Over it,
   * `start_session` does not degrade — it fails to parse, and the workout cannot
   * begin at all. A unilateral exercise spends the budget twice as fast.
   */
  it("keeps an over-long unilateral plan inside the schema's own set-log limit", () => {
    const { payload } = materializeSession(
      plan([plannedExercise({ exerciseId: EXERCISE_ID, sets: 100 })]),
      { now: NOW, timezone: "America/Chicago", exerciseNames: unilateral },
    );

    expect(payload.exerciseLogs[0]?.setLogs).toHaveLength(40);
    expect(
      workoutOperationSchema.safeParse({
        operationId: newOperationId(),
        kind: "start_session",
        entityId: newOperationId(),
        payload,
      }).success,
    ).toBe(true);
  });

  it("keeps an over-long bilateral plan inside it too", () => {
    const { payload } = materializeSession(
      plan([plannedExercise({ exerciseId: EXERCISE_ID, sets: 100 })]),
      { now: NOW, timezone: "America/Chicago" },
    );

    expect(payload.exerciseLogs[0]?.setLogs).toHaveLength(40);
    expect(
      workoutOperationSchema.safeParse({
        operationId: newOperationId(),
        kind: "start_session",
        entityId: newOperationId(),
        payload,
      }).success,
    ).toBe(true);
  });
});

it("freezes the displayed progression target separately from blank actuals and a changed plan", async () => {
  const { sessionSnapshotFrom } = await import("@/lib/workouts/materialize-session");
  const { sessionPlanFor } = await import("@/lib/workouts/planned-exercise");
  const { setEntryFor } = await import("@/lib/workouts/set-entry");
  const exercise = plannedExercise({
    targetDurationSeconds: 45,
    prescription: {
      policy: "time",
      kind: "up",
      unit: "kg",
      weight: null,
      reps: null,
      sets: 3,
      seconds: 50,
      why: ["Next hold: {0} seconds", 50],
    },
  });
  const original = plan([exercise]);
  const created = materializeSession(original, {
    now: NOW,
    timezone: "America/Chicago",
  });
  const frozen = created.payload.exerciseLogs[0]!.targetSnapshot!;
  expect(frozen.sets[0]!.values.durationSeconds).toBe(50);
  expect(frozen.sets[0]!.sources.durationSeconds).toBe("progression");
  expect(created.payload.exerciseLogs[0]!.setLogs[0]!.durationSeconds).toBeUndefined();
  const resumed = sessionSnapshotFrom(created);
  original.name = "Changed day";
  exercise.targetDurationSeconds = 120;
  const resumedPlan = sessionPlanFor(resumed, original)!;
  expect(resumedPlan.name).toBe("Lower A");
  expect(resumedPlan.plannedExercises[0]!.targetDurationSeconds).toBe(45);
  const actual = resumed.exerciseLogs[0]!.setLogs[0]!;
  expect(actual.durationSeconds).toBeNull();
  expect(
    setEntryFor({
      set: actual,
      planned: resumedPlan.plannedExercises[0]!,
      target: frozen.sets[0],
      unit: "kg",
    }).duration,
  ).toBe(50);
  expect(
    setEntryFor({
      set: { ...actual, durationSeconds: 51 },
      planned: null,
      target: frozen.sets[0],
      unit: "kg",
    }).duration,
  ).toBe(51);
  expect(frozen.sets[0]!.values.durationSeconds).toBe(50);
});

describe("openingTargets", () => {
  /*
   * The Start tab prints these before anything starts, so they are only worth
   * printing if they are what the start then freezes into the log.
   */
  it("gives exactly the targets a start freezes, for either laterality", () => {
    const prescribed = plannedExercise({
      prescription: {
        policy: "linear",
        kind: "up",
        unit: "kg",
        weight: 67.5,
        reps: 8,
        sets: 3,
        seconds: null,
        why: ["Up to {0} kg.", 67.5],
      },
    });
    const single = plannedExercise({ position: 1, targetRir: 2 });

    for (const laterality of ["bilateral", "unilateral"]) {
      const session = materializeSession(plan([prescribed, single]), {
        now: NOW,
        timezone: "UTC",
        exerciseNames: [
          { id: prescribed.exerciseId, laterality },
          { id: single.exerciseId, laterality },
        ],
      });
      const [first, second] = session.payload.exerciseLogs;

      expect(openingTargets(prescribed, laterality)).toEqual(
        first?.targetSnapshot?.sets,
      );
      expect(openingTargets(single, laterality)).toEqual(second?.targetSnapshot?.sets);
    }
  });
});

describe("materializeFreestyleSession", () => {
  const pick = (overrides: Partial<FreestylePick> = {}): FreestylePick => ({
    id: newOperationId(),
    modality: "strength",
    laterality: "bilateral",
    ...overrides,
  });
  const build = (picks: FreestylePick[]) =>
    materializeFreestyleSession(picks, { now: NOW, timezone: "America/Chicago" });

  it("produces a start the wire schema accepts, with no plan behind it", () => {
    const { sessionId, payload } = build([pick(), pick({ modality: "timed" })]);

    const parsed = workoutOperationSchema.safeParse({
      operationId: newOperationId(),
      kind: "start_session",
      entityId: sessionId,
      payload,
    });

    expect(parsed.success).toBe(true);
    expect(payload.cycleId).toBeNull();
    expect(payload.workoutDayId).toBeNull();
    for (const absent of ["planRevision", "plannedFor", "startContext", "repeat"]) {
      expect(payload).not.toHaveProperty(absent);
    }
    expect(payload.startedAt).toBe(NOW.toISOString());
    expect(payload.timezone).toBe("America/Chicago");
    for (const log of payload.exerciseLogs) expect(log.plannedExerciseId).toBeNull();
  });

  it("keeps the tap order, numbers the positions from zero and drops a repeated pick", () => {
    const [first, second, third] = [pick(), pick(), pick()] as [
      FreestylePick,
      FreestylePick,
      FreestylePick,
    ];

    const { payload } = build([second, first, second, third]);

    expect(payload.exerciseLogs.map((log) => log.exerciseId)).toEqual([
      second.id,
      first.id,
      third.id,
    ]);
    expect(payload.exerciseLogs.map((log) => log.position)).toEqual([0, 1, 2]);
  });

  it("gives a bilateral exercise one empty row and a unilateral one a left and right pair", () => {
    const { payload } = build([pick(), pick({ laterality: "unilateral" })]);
    const [bilateral, unilateral] = payload.exerciseLogs;

    expect(bilateral?.setLogs.map(({ id: _id, ...row }) => row)).toEqual([
      { setNumber: 1 },
    ]);
    expect(unilateral?.setLogs.map(({ id: _id, ...row }) => row)).toEqual([
      { setNumber: 1, side: "left" },
      { setNumber: 1, side: "right" },
    ]);
    const ids = payload.exerciseLogs.flatMap((log) => [
      log.id,
      ...log.setLogs.map((set) => set.id),
    ]);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("treats a pick with no laterality, as an older cache names it, as bilateral", () => {
    const { payload } = build([
      pick({ laterality: null }),
      pick({ laterality: undefined }),
    ]);

    expect(payload.exerciseLogs.map((log) => log.setLogs.length)).toEqual([1, 1]);
  });

  it("captures a target with no values and every source unknown, matching its rows", () => {
    const picks = [
      pick({ modality: "strength" }),
      pick({ modality: "bodyweight" }),
      pick({ modality: "isometric" }),
      pick({ modality: "cardio", laterality: "unilateral" }),
    ];

    const { payload } = build(picks);

    for (const [index, log] of payload.exerciseLogs.entries()) {
      const target = log.targetSnapshot!;
      expect(target).toMatchObject({
        version: 1,
        exerciseId: picks[index]!.id,
        plannedExerciseId: null,
        modality: picks[index]!.modality,
        manual: false,
        reason: null,
        previousSessionId: null,
        displayPrescription: null,
      });
      expect(target.sets.map((set) => [set.setNumber, set.side])).toEqual(
        log.setLogs.map((set) => [set.setNumber, set.side ?? "both"]),
      );
      for (const set of target.sets) {
        expect(Object.values(set.values).every((value) => value === null)).toBe(true);
        expect(Object.values(set.sources).every((source) => source === "unknown")).toBe(
          true,
        );
        expect(set.isWarmup).toBe(false);
      }
    }
  });

  it("leaves every row uncompleted and carrying no measurement", () => {
    const { payload } = build([pick()]);

    for (const set of payload.exerciseLogs[0]!.setLogs) {
      expect(set.completed).toBeUndefined();
      expect(set.reps).toBeUndefined();
      expect(set.loadKg).toBeUndefined();
    }
  });

  it("refuses an empty list and one longer than a workout holds, before anything is queued", () => {
    expect(() => build([])).toThrow();
    const many = Array.from({ length: MAX_EXERCISE_LOGS_PER_SESSION + 1 }, () =>
      pick(),
    );
    expect(() => build(many)).toThrow(/up to 40 exercises/);
    expect(
      build(many.slice(0, MAX_EXERCISE_LOGS_PER_SESSION)).payload.exerciseLogs,
    ).toHaveLength(MAX_EXERCISE_LOGS_PER_SESSION);
  });

  it("counts the cap after dropping a repeated pick", () => {
    const one = pick();

    expect(
      build(Array.from({ length: MAX_EXERCISE_LOGS_PER_SESSION + 5 }, () => one))
        .payload.exerciseLogs,
    ).toHaveLength(1);
  });

  it("renders as an active session with no day, and the logs carry their own target", () => {
    const session = build([pick({ modality: "timed" })]);

    const rendered = sessionSnapshotFrom(session);

    expect(rendered.cycleId).toBeNull();
    expect(rendered.workoutDayId).toBeNull();
    expect(rendered).not.toHaveProperty("startContext");
    expect(rendered.exerciseLogs[0]?.plannedExerciseId).toBeNull();
    expect(rendered.exerciseLogs[0]?.targetSnapshot?.modality).toBe("timed");
    expect(rendered.exerciseLogs[0]?.setLogs.every((set) => !set.completed)).toBe(true);
  });
});

describe("sessionPlanFor", () => {
  it("gives a workout begun outside the plan no plan, though today's plan holds the same exercise", () => {
    const todays = plan([plannedExercise()]);
    const sameExercise = todays.plannedExercises[0]!.exerciseId;
    const session = sessionSnapshotFrom(
      materializeFreestyleSession([{ id: sameExercise, modality: "strength" }], {
        now: NOW,
        timezone: "UTC",
      }),
    );

    expect(sessionPlanFor(session, todays)).toBeNull();
    expect(sessionPlanFor(session, null)).toBeNull();
  });

  it("still reads today's plan with no session, and for a planned session with no frozen context", () => {
    const todays = plan([plannedExercise()]);
    const planned = sessionSnapshotFrom(
      materializeSession(todays, { now: NOW, timezone: "UTC" }),
    );
    const { startContext: _context, ...legacy } = planned;

    expect(sessionPlanFor(null, todays)).toBe(todays);
    expect(planned.workoutDayId).toBe(todays.workoutDayId);
    expect(sessionPlanFor(legacy, todays)).toBe(todays);
  });

  it("keeps reading a planned session's own frozen day", () => {
    const todays = plan([plannedExercise()]);
    const planned = sessionSnapshotFrom(
      materializeSession(todays, { now: NOW, timezone: "UTC" }),
    );

    const resumed = sessionPlanFor(planned, null);

    expect(resumed?.workoutDayId).toBe(todays.workoutDayId);
    expect(resumed?.plannedExercises).toHaveLength(1);
  });
});
