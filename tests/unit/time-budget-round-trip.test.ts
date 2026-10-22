import { beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";

import type {
  SnapshotTodayPlanPayload,
  WorkoutSnapshotPayload,
} from "@/lib/workouts/snapshot";
import {
  selectTimeBudgetVariant,
  timeBudgetInputFromContext,
  timeBudgetMatchesSelection,
  type TimeBudgetSlot,
  type TimeBudgetVariant,
} from "@/domain/workouts/time-budget-variant";
import {
  serializePreparationFacts,
  workoutPreparationFactsSchema,
  type WorkoutPreparationFacts,
} from "@/lib/workouts/workout-preparation";
import { workoutOperationSchema } from "@/lib/workouts/operations";
import { readSessionStartContext } from "@/domain/workouts/session-start-context";

/**
 * From a cached plan to the bytes the server will judge, and back again.
 *
 * The device decides which work to keep from `todayPlan`; the server re-decides
 * from the materialized context and the signed proof. Those are different
 * objects, so this fixes the one property that makes the feature safe to use
 * offline: running the selector again over what is ACTUALLY queued reproduces
 * the choice exactly. A disagreement here is a workout that can never sync.
 *
 * The same file pins the ordinary path byte for byte, because adding the
 * shorter-workout branch must not have changed what a normal Start produces.
 */

let counter = 0;
vi.mock("@/lib/offline/uuid", () => ({
  newOperationId: () => {
    counter += 1;
    return `00000000-0000-7000-8000-${String(counter).padStart(12, "0")}`;
  },
}));

const enqueueOperation = vi.fn();
vi.mock("@/lib/offline/queue", () => ({
  enqueueOperation: (...args: unknown[]) => enqueueOperation(...args),
}));

const { materializeSession } = await import("@/lib/workouts/materialize-session");
const { startWorkout, TimeBudgetPreflightError } =
  await import("@/features/workouts/start-workout");

const CYCLE_ID = "018f0000-0000-7000-8000-000000000001";
const DAY_ID = "018f0000-0000-7000-8000-000000000002";
const GROUP_ID = "018f0000-0000-7000-8000-000000000003";
const SLOT_IDS = [
  "018f0000-0000-7000-8000-000000000010",
  "018f0000-0000-7000-8000-000000000011",
  "018f0000-0000-7000-8000-000000000012",
  "018f0000-0000-7000-8000-000000000013",
] as const;
const EXERCISE_IDS = [
  "018f0000-0000-7000-8000-000000000020",
  "018f0000-0000-7000-8000-000000000021",
  "018f0000-0000-7000-8000-000000000022",
  "018f0000-0000-7000-8000-000000000023",
] as const;
const USER_ID = "018f0000-0000-7000-8000-000000000099";

const NOW = new Date("2026-08-29T15:00:00.000Z");

type Planned = SnapshotTodayPlanPayload["plannedExercises"][number];

function slot(
  overrides: Partial<Planned> & Pick<Planned, "id" | "exerciseId" | "position">,
): Planned {
  return {
    groupId: null,
    groupPosition: null,
    sets: 3,
    repMin: 8,
    repMax: 12,
    targetLoadKg: null,
    targetRir: null,
    targetRpe: null,
    targetDurationSeconds: null,
    targetDistanceM: null,
    targetAssistedLoadKg: null,
    restSeconds: 120,
    progressionStrategy: "double_progression",
    note: null,
    previousPerformance: null,
    prescription: null,
    ...overrides,
  };
}

/**
 * A day with everything that has ever been got wrong in one plan: a superset
 * whose members sit either side of an ungrouped exercise, a held isometric, a
 * prescribed set list with a warm-up, a unilateral exercise, and one slot whose
 * exercise the cached snapshot has no name for at all.
 */
function goldenPlan(): SnapshotTodayPlanPayload {
  return {
    cycleId: CYCLE_ID,
    planRevision: 4,
    cycleStartsOn: "2026-08-24",
    date: "2026-08-29",
    dayOffset: 5,
    workoutDayId: DAY_ID,
    name: "Lower A",
    isRest: false,
    estimatedMinutes: 60,
    notes: null,
    groups: [
      {
        id: GROUP_ID,
        kind: "superset",
        label: "A",
        rounds: 3,
        restSecondsAfter: 90,
        position: 0,
      },
    ],
    plannedExercises: [
      slot({ id: SLOT_IDS[0], exerciseId: EXERCISE_IDS[0], position: 0 }),
      slot({
        id: SLOT_IDS[1],
        exerciseId: EXERCISE_IDS[1],
        position: 1,
        groupId: GROUP_ID,
        groupPosition: 0,
        restSeconds: 60,
        repMin: 10,
        repMax: 10,
      }),
      slot({
        id: SLOT_IDS[2],
        exerciseId: EXERCISE_IDS[2],
        position: 2,
        repMin: null,
        repMax: null,
        targetDurationSeconds: 45,
        restSeconds: 60,
        progressionStrategy: "time_progression",
      }),
      slot({
        id: SLOT_IDS[3],
        exerciseId: EXERCISE_IDS[3],
        position: 3,
        groupId: GROUP_ID,
        groupPosition: 1,
        restSeconds: 60,
        repMin: 12,
        repMax: 12,
        plannedSets: {
          version: 1,
          items: [
            {
              setNumber: 1,
              role: "warmup",
              reps: 8,
              durationSeconds: null,
              tempo: null,
            },
            {
              setNumber: 2,
              role: "working",
              reps: 12,
              durationSeconds: null,
              tempo: null,
            },
            {
              setNumber: 3,
              role: "working",
              reps: 12,
              durationSeconds: null,
              tempo: null,
            },
          ],
        },
      }),
    ],
    progress: { sessionsDone: 2, streakWeeks: 1 },
  };
}

/** No entry for the third exercise: the snapshot simply does not name it. */
function goldenNames(): WorkoutSnapshotPayload["exerciseNames"] {
  return [
    {
      id: EXERCISE_IDS[0],
      name: "Back Squat",
      modality: "strength",
      laterality: "bilateral",
      substitutionFor: [],
      mediaGifPath: null,
      mediaImagePath: null,
    },
    {
      id: EXERCISE_IDS[1],
      name: "Split Squat",
      modality: "strength",
      laterality: "unilateral",
      substitutionFor: [],
      mediaGifPath: null,
      mediaImagePath: null,
    },
    {
      id: EXERCISE_IDS[3],
      name: "Row",
      modality: "strength",
      laterality: "bilateral",
      substitutionFor: [],
      mediaGifPath: null,
      mediaImagePath: null,
    },
  ];
}

const BUCKETS: Record<string, "knee" | "arms" | "core" | "other"> = {
  [SLOT_IDS[0]]: "knee",
  [SLOT_IDS[1]]: "arms",
  [SLOT_IDS[2]]: "other",
  [SLOT_IDS[3]]: "core",
};

type Estimator = 1 | 2 | 3;

/** A proof issued under protection policy 2 states which slots are cardio. */
type Protection = { policy: 1 | 2; cardioSlotIds?: readonly string[] };

function goldenFacts(
  estimator: Estimator = 2,
  protection: Protection = { policy: 1 },
): WorkoutPreparationFacts {
  const plan = goldenPlan();
  return workoutPreparationFactsSchema.parse({
    version: 1,
    userId: USER_ID,
    cycleId: CYCLE_ID,
    workoutDayId: DAY_ID,
    planRevision: 4,
    plannedFor: plan.date,
    selectorVersion: 1,
    protectionPolicyVersion: protection.policy,
    durationEstimatorVersion: estimator,
    groups: plan.groups.map((group) => ({
      id: group.id,
      kind: group.kind,
      restSecondsAfter: group.restSecondsAfter,
      position: group.position,
    })),
    slots: plan.plannedExercises.map((row) => ({
      id: row.id,
      exerciseId: row.exerciseId,
      position: row.position,
      groupId: row.groupId,
      patternBucket: BUCKETS[row.id]!,
      ...(protection.policy === 2
        ? { cardio: protection.cardioSlotIds?.includes(row.id) ?? false }
        : {}),
    })),
  });
}

/** A token body the device can read; only the server can make the signature. */
function unsignedToken(facts: WorkoutPreparationFacts): string {
  return `${Buffer.from(serializePreparationFacts(facts), "utf8").toString("base64url")}.${Buffer.from(
    "signature-belongs-to-the-server",
  ).toString("base64url")}`;
}

/** What the duration chooser's preview would compute, from the cached plan. */
function previewSelection(
  budgetMinutes: number,
  estimator: Estimator = 2,
  protection: Protection = { policy: 1 },
) {
  const plan = goldenPlan();
  const names = goldenNames();
  const slots: TimeBudgetSlot[] = plan.plannedExercises.map((row) => ({
    id: row.id,
    position: row.position,
    groupId: row.groupId,
    groupPosition: row.groupPosition,
    laterality: names.find((name) => name.id === row.exerciseId)?.laterality ?? null,
    sets: row.sets,
    repMin: row.repMin,
    repMax: row.repMax,
    targetDurationSeconds: row.targetDurationSeconds,
    restSeconds: row.restSeconds,
    plannedSets: row.plannedSets ?? null,
    patternBucket: BUCKETS[row.id]!,
    cardio: protection.cardioSlotIds?.includes(row.id) ?? false,
  }));
  return selectTimeBudgetVariant({
    slots,
    groups: plan.groups,
    budgetMinutes,
    versions: { selector: 1, protection: protection.policy, estimator },
  });
}

beforeEach(() => {
  counter = 0;
  enqueueOperation.mockReset();
});

describe("an ordinary start", () => {
  /**
   * The materialized tree, hashed.
   *
   * Captured from this module before the shorter-workout branch existed, with
   * the id generator stubbed so only real content can move it. Regenerate it
   * ONLY together with a deliberate decision to change what a normal Start
   * sends — every byte of this payload is what the server validates against the
   * plan, and what a queued workout replays days later.
   */
  const V1_PAYLOAD_SHA256 =
    "48a2a971e344ffb879cb08d9956b3b5441d8039062a26e75d2d2ce85c22ce0a3";

  it("is byte for byte what it was before shorter workouts existed", () => {
    const session = materializeSession(goldenPlan(), {
      now: NOW,
      timezone: "America/Chicago",
      exerciseNames: goldenNames(),
    });
    const json = JSON.stringify(session);
    expect(json).toHaveLength(13_244);
    expect(createHash("sha256").update(json).digest("hex")).toBe(V1_PAYLOAD_SHA256);
    expect(session.payload.startContext?.version).toBe(1);
  });

  it("still accepts every slot and gives every one a log", () => {
    const session = materializeSession(goldenPlan(), {
      now: NOW,
      timezone: "America/Chicago",
      exerciseNames: goldenNames(),
    });
    expect(session.payload.startContext?.acceptedSlotIds).toEqual([...SLOT_IDS]);
    expect(
      session.payload.startContext?.baseSlots.every(
        (slot) => slot.exerciseLogId !== null,
      ),
    ).toBe(true);
    expect(session.payload.exerciseLogs).toHaveLength(4);
  });
});

/**
 * The same plan, proved under each estimator.
 *
 * A workout queued before the second estimator shipped is drained after it,
 * and carries the first one in both its intent and its signed proof. The two
 * estimators choose DIFFERENT work for this day at this budget, which is what
 * makes the first case a real test of version selection: judge it with the
 * newest estimator and the rerun disagrees with what the user actually did.
 */
const ESTIMATOR_CASES = [
  {
    estimator: 1 as const,
    base: 25,
    accepted: 20,
    retained: [SLOT_IDS[0], GROUP_ID],
    deferred: [SLOT_IDS[2]],
    // Position 3 survives because position 1 did, across the gap at position 2.
    slots: [SLOT_IDS[0], SLOT_IDS[1], SLOT_IDS[3]],
  },
  {
    estimator: 2 as const,
    base: 34,
    accepted: 16,
    retained: [SLOT_IDS[0]],
    deferred: [GROUP_ID, SLOT_IDS[2]],
    slots: [SLOT_IDS[0]],
  },
  {
    estimator: 3 as const,
    base: 31,
    accepted: 12,
    retained: [SLOT_IDS[0]],
    deferred: [GROUP_ID, SLOT_IDS[2]],
    slots: [SLOT_IDS[0]],
  },
];

describe("the two estimators disagree about this day", () => {
  it("choose different work at the same budget", () => {
    const first = previewSelection(20, 1);
    const second = previewSelection(20, 2);
    if (first.status !== "variant" || second.status !== "variant")
      throw new Error("both estimators should shorten this day");
    expect(second.deferredUnitIds).not.toEqual(first.deferredUnitIds);
    expect(second.baseEstimatedMinutes).toBeGreaterThan(first.baseEstimatedMinutes);
  });

  it("judges a queued start proved with the old estimator by the old estimator", () => {
    const first = previewSelection(20, 1);
    if (first.status !== "variant") throw new Error(first.status);
    const session = materializeSession(goldenPlan(), {
      now: NOW,
      timezone: "America/Chicago",
      exerciseNames: goldenNames(),
      timeBudget: {
        selection: first,
        budgetMinutes: 20,
        proof: unsignedToken(goldenFacts(1)),
      },
    });
    const context = session.payload.startContext!;
    if (context.version !== 2) throw new Error("expected a shorter-workout context");
    expect(context.timeBudget.durationEstimatorVersion).toBe(1);

    const rerun = selectTimeBudgetVariant(
      timeBudgetInputFromContext(context, goldenFacts(1)),
    );
    if (rerun.status !== "variant") throw new Error(rerun.status);
    expect(
      timeBudgetMatchesSelection(context.timeBudget, context.acceptedSlotIds, rerun),
    ).toBe(true);

    // The newest estimator, applied to the same bytes, would not agree.
    const misjudged = selectTimeBudgetVariant({
      ...timeBudgetInputFromContext(context, goldenFacts(1)),
      versions: { selector: 1, protection: 1, estimator: 2 },
    });
    if (misjudged.status !== "variant") throw new Error(misjudged.status);
    expect(
      timeBudgetMatchesSelection(
        context.timeBudget,
        context.acceptedSlotIds,
        misjudged,
      ),
    ).toBe(false);
  });

  it("stamps a new start with the protection policy its proof names", () => {
    for (const policy of [1, 2] as const) {
      const protection = { policy, cardioSlotIds: [SLOT_IDS[2]] };
      const selection = previewSelection(20, 3, protection);
      if (selection.status !== "variant") throw new Error(selection.status);
      const session = materializeSession(goldenPlan(), {
        now: NOW,
        timezone: "America/Chicago",
        exerciseNames: goldenNames(),
        timeBudget: {
          selection,
          budgetMinutes: 20,
          proof: unsignedToken(goldenFacts(3, protection)),
        },
      });
      const context = session.payload.startContext!;
      if (context.version !== 2) throw new Error("expected a shorter-workout context");
      expect(context.timeBudget.protectionPolicyVersion).toBe(policy);
    }
  });

  it("re-derives a choice that protects cardio from the queued context and its proof", () => {
    const protection = { policy: 2 as const, cardioSlotIds: [SLOT_IDS[2]] };
    const selection = previewSelection(20, 3, protection);
    if (selection.status !== "variant") throw new Error(selection.status);
    // The last unit would have gone first without the protection.
    expect(selection.retainedUnitIds).toEqual([SLOT_IDS[0], SLOT_IDS[2]]);
    expect(selection.deferredUnitIds).toEqual([GROUP_ID]);

    const facts = goldenFacts(3, protection);
    const session = materializeSession(goldenPlan(), {
      now: NOW,
      timezone: "America/Chicago",
      exerciseNames: goldenNames(),
      timeBudget: { selection, budgetMinutes: 20, proof: unsignedToken(facts) },
    });
    const context = session.payload.startContext!;
    if (context.version !== 2) throw new Error("expected a shorter-workout context");

    const rerun = selectTimeBudgetVariant(timeBudgetInputFromContext(context, facts));
    if (rerun.status !== "variant") throw new Error(rerun.status);
    expect(
      timeBudgetMatchesSelection(context.timeBudget, context.acceptedSlotIds, rerun),
    ).toBe(true);

    // The same bytes judged by the first policy defer the cardio slot instead.
    const replay = selectTimeBudgetVariant({
      ...timeBudgetInputFromContext(context, facts),
      versions: { selector: 1, protection: 1, estimator: 3 },
    });
    if (replay.status !== "variant") throw new Error(replay.status);
    expect(replay.deferredUnitIds).toEqual([GROUP_ID, SLOT_IDS[2]]);
  });

  it("stamps a new start with the estimator its proof names", () => {
    for (const estimator of [1, 2, 3] as const) {
      const selection = previewSelection(20, estimator);
      if (selection.status !== "variant") throw new Error(selection.status);
      const session = materializeSession(goldenPlan(), {
        now: NOW,
        timezone: "America/Chicago",
        exerciseNames: goldenNames(),
        timeBudget: {
          selection,
          budgetMinutes: 20,
          proof: unsignedToken(goldenFacts(estimator)),
        },
      });
      const context = session.payload.startContext!;
      if (context.version !== 2) throw new Error("expected a shorter-workout context");
      expect(context.timeBudget.durationEstimatorVersion).toBe(estimator);
    }
  });
});

describe.each(ESTIMATOR_CASES)(
  "an accepted shorter version of the same plan (estimator $estimator)",
  (expected) => {
    const BUDGET = 20;

    function accepted(): TimeBudgetVariant {
      const selection = previewSelection(BUDGET, expected.estimator);
      if (selection.status !== "variant") throw new Error(selection.status);
      return selection;
    }

    const proof = () => unsignedToken(goldenFacts(expected.estimator));

    it("defers whole units from the end and keeps a split superset whole", () => {
      const selection = accepted();
      expect(selection.baseEstimatedMinutes).toBe(expected.base);
      expect(selection.acceptedEstimatedMinutes).toBe(expected.accepted);
      expect(selection.retainedUnitIds).toEqual(expected.retained);
      expect(selection.deferredUnitIds).toEqual(expected.deferred);
      expect(selection.acceptedSlotIds).toEqual(expected.slots);
    });

    it("materializes logs for the accepted work and base slots for the whole day", () => {
      const session = materializeSession(goldenPlan(), {
        now: NOW,
        timezone: "America/Chicago",
        exerciseNames: goldenNames(),
        timeBudget: { selection: accepted(), budgetMinutes: BUDGET, proof: proof() },
      });
      const context = session.payload.startContext!;
      expect(context.version).toBe(2);
      expect(session.payload.exerciseLogs.map((log) => log.plannedExerciseId)).toEqual(
        expected.slots,
      );
      expect(context.baseSlots.map((slot) => slot.id)).toEqual([...SLOT_IDS]);

      const deferred = context.baseSlots.find((slot) => slot.id === SLOT_IDS[2])!;
      expect(deferred.exerciseLogId).toBeNull();
      // Deferred work still states the sets it would have been: the review has to
      // be able to say how much was set aside without a log to count.
      expect(deferred.workingSets).toEqual([
        { setNumber: 1, sides: ["both"] },
        { setNumber: 2, sides: ["both"] },
        { setNumber: 3, sides: ["both"] },
      ]);
    });

    it("keeps every retained slot exactly as an ordinary start would have frozen it", () => {
      const ordinary = materializeSession(goldenPlan(), {
        now: NOW,
        timezone: "America/Chicago",
        exerciseNames: goldenNames(),
      });
      counter = 0;
      const shorter = materializeSession(goldenPlan(), {
        now: NOW,
        timezone: "America/Chicago",
        exerciseNames: goldenNames(),
        timeBudget: { selection: accepted(), budgetMinutes: BUDGET, proof: proof() },
      });
      for (const id of expected.slots) {
        const before = ordinary.payload.startContext!.baseSlots.find(
          (s) => s.id === id,
        );
        const after = shorter.payload.startContext!.baseSlots.find((s) => s.id === id);
        // Ids differ only where the generator ran a different number of times;
        // everything the plan prescribes is identical.
        expect({ ...after, exerciseLogId: null }).toEqual({
          ...before,
          exerciseLogId: null,
        });
      }
    });

    it("is a valid operation whose context re-parses as version 2", () => {
      const session = materializeSession(goldenPlan(), {
        now: NOW,
        timezone: "America/Chicago",
        exerciseNames: goldenNames(),
        timeBudget: { selection: accepted(), budgetMinutes: BUDGET, proof: proof() },
      });
      const parsed = workoutOperationSchema.options[0].parse({
        operationId: "018f0000-0000-7000-8000-0000000000aa",
        kind: "start_session",
        entityId: session.sessionId,
        payload: session.payload,
      });
      expect(parsed.payload.startContext).toEqual(session.payload.startContext);
      expect(readSessionStartContext(session.payload.startContext)).toEqual(
        session.payload.startContext,
      );
    });

    it("re-derives the same choice from the queued context, not from the plan", () => {
      const session = materializeSession(goldenPlan(), {
        now: NOW,
        timezone: "America/Chicago",
        exerciseNames: goldenNames(),
        timeBudget: { selection: accepted(), budgetMinutes: BUDGET, proof: proof() },
      });
      const context = session.payload.startContext!;
      if (context.version !== 2) throw new Error("expected a shorter-workout context");
      const rerun = selectTimeBudgetVariant(
        timeBudgetInputFromContext(context, goldenFacts(expected.estimator)),
      );
      expect(rerun.status).toBe("variant");
      if (rerun.status !== "variant") return;
      expect(
        timeBudgetMatchesSelection(context.timeBudget, context.acceptedSlotIds, rerun),
      ).toBe(true);
    });
  },
);

describe("the pre-flight before anything is queued", () => {
  const BUDGET = 20;
  const db = {} as never;

  function accepted(): TimeBudgetVariant {
    const selection = previewSelection(BUDGET);
    if (selection.status !== "variant") throw new Error(selection.status);
    return selection;
  }

  it("queues the shorter workout when the rerun agrees", async () => {
    const sessionId = await startWorkout(db, goldenPlan(), {
      now: NOW,
      timezone: "America/Chicago",
      exerciseNames: goldenNames(),
      timeBudget: {
        selection: accepted(),
        budgetMinutes: BUDGET,
        proof: unsignedToken(goldenFacts()),
      },
    });
    expect(enqueueOperation).toHaveBeenCalledOnce();
    const queued = enqueueOperation.mock.calls[0]![1] as {
      operation: { entityId: string; payload: { startContext?: { version: number } } };
    };
    expect(queued.operation.entityId).toBe(sessionId);
    expect(queued.operation.payload.startContext?.version).toBe(2);
  });

  it("queues a shorter workout proved with the old estimator, which only that estimator agrees with", async () => {
    const first = previewSelection(BUDGET, 1);
    if (first.status !== "variant") throw new Error(first.status);
    const sessionId = await startWorkout(db, goldenPlan(), {
      now: NOW,
      timezone: "America/Chicago",
      exerciseNames: goldenNames(),
      timeBudget: {
        selection: first,
        budgetMinutes: BUDGET,
        proof: unsignedToken(goldenFacts(1)),
      },
    });
    const queued = enqueueOperation.mock.calls[0]![1] as {
      operation: {
        entityId: string;
        payload: {
          startContext?: { timeBudget?: { durationEstimatorVersion: number } };
        };
      };
    };
    expect(queued.operation.entityId).toBe(sessionId);
    expect(
      queued.operation.payload.startContext?.timeBudget?.durationEstimatorVersion,
    ).toBe(1);
  });

  it("queues nothing when the claimed minutes are not what the selector says", async () => {
    await expect(
      startWorkout(db, goldenPlan(), {
        now: NOW,
        timezone: "America/Chicago",
        exerciseNames: goldenNames(),
        timeBudget: {
          selection: { ...accepted(), acceptedEstimatedMinutes: 12 },
          budgetMinutes: BUDGET,
          proof: unsignedToken(goldenFacts()),
        },
      }),
    ).rejects.toThrow(TimeBudgetPreflightError);
    expect(enqueueOperation).not.toHaveBeenCalled();
  });

  it("queues nothing when the proof cannot be read on this device", async () => {
    await expect(
      startWorkout(db, goldenPlan(), {
        now: NOW,
        timezone: "America/Chicago",
        exerciseNames: goldenNames(),
        timeBudget: {
          selection: accepted(),
          budgetMinutes: BUDGET,
          proof: "not-a-token",
        },
      }),
    ).rejects.toThrow(TimeBudgetPreflightError);
    expect(enqueueOperation).not.toHaveBeenCalled();
  });

  it("queues nothing when the proof describes a differently classified plan", async () => {
    // The device's preview kept the superset because it read it as accessory
    // work; a proof saying it is a hinge protects it, so the partition the
    // device is about to queue is not the one these facts produce.
    const drifted = workoutPreparationFactsSchema.parse({
      ...goldenFacts(),
      slots: goldenFacts().slots.map((slot) =>
        slot.id === SLOT_IDS[2] ? { ...slot, patternBucket: "hinge" as const } : slot,
      ),
    });
    await expect(
      startWorkout(db, goldenPlan(), {
        now: NOW,
        timezone: "America/Chicago",
        exerciseNames: goldenNames(),
        timeBudget: {
          selection: accepted(),
          budgetMinutes: BUDGET,
          proof: unsignedToken(drifted),
        },
      }),
    ).rejects.toThrow(TimeBudgetPreflightError);
    expect(enqueueOperation).not.toHaveBeenCalled();
  });

  it("leaves an ordinary start untouched by any of this", async () => {
    await startWorkout(db, goldenPlan(), {
      now: NOW,
      timezone: "America/Chicago",
      exerciseNames: goldenNames(),
    });
    const queued = enqueueOperation.mock.calls[0]![1] as {
      operation: { payload: { startContext?: { version: number } } };
    };
    expect(queued.operation.payload.startContext?.version).toBe(1);
  });
});
