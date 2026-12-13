import { describe, expect, it } from "vitest";

import { projectPendingOps } from "@/lib/workouts/active-session";
import { blocksFor } from "@/lib/workouts/exercise-groups";
import { plannedExerciseFor } from "@/lib/workouts/planned-exercise";
import { restSecondsFor } from "@/lib/workouts/rest-timer";
import { newOperationId } from "@/lib/offline/uuid";
import type { PendingOp } from "@/lib/offline/db";
import type { WorkoutSnapshotPayload } from "@/lib/workouts/snapshot";

/**
 * Projecting a queued substitution without losing the plan row behind it.
 *
 * The server updates `exercise_id`, `substituted`, `substitution_reason` and
 * `substituted_at` and never touches `planned_exercise_id` (`sessions.ts`), so a substituted exercise
 * keeps the targets, the rest length and the group of the row it replaced. These
 * are the tests that keep the client projection honest about that, and they are
 * written before the applier exists rather than after.
 *
 * What breaks if the link is lost: rest drops to the profile default,
 * `targetAssistedLoadKg` goes so an assisted row becomes bodyweight, and
 * `blocksFor` cannot resolve the group, so a superset visibly ungroups mid-set.
 */

const GROUP_ID = newOperationId();
const PLAN_ROW_1 = newOperationId();
const PLAN_ROW_2 = newOperationId();
const EXERCISE_1 = newOperationId();
const EXERCISE_2 = newOperationId();
const REPLACEMENT = newOperationId();
const LOG_1 = newOperationId();
const LOG_2 = newOperationId();

const DEFAULT_REST = 120;

function plannedRow(overrides: {
  id: string;
  exerciseId: string;
  position: number;
  groupPosition: number;
  restSeconds: number;
}) {
  return {
    groupId: GROUP_ID,
    sets: 3,
    repMin: 5,
    repMax: 8,
    targetLoadKg: null,
    targetRir: null,
    targetRpe: null,
    targetDurationSeconds: null,
    targetDistanceM: null,
    targetAssistedLoadKg: "20.00",
    progressionStrategy: "linear" as const,
    note: null,
    previousPerformance: null,
    prescription: null,
    ...overrides,
  };
}

/**
 * A superset of two exercises, both under way.
 *
 * Grouped deliberately: the group is what a re-minted log would silently drop,
 * and a flat list would not notice.
 */
function snapshot(): WorkoutSnapshotPayload {
  return {
    activeSession: {
      id: newOperationId(),
      cycleId: null,
      workoutDayId: null,
      startedAt: "2026-09-01T15:00:00.000Z",
      timezone: "America/Chicago",
      energy: null,
      soreness: null,
      notes: null,
      exerciseLogs: [LOG_1, LOG_2].map((id, index) => ({
        id,
        plannedExerciseId: index === 0 ? PLAN_ROW_1 : PLAN_ROW_2,
        exerciseId: index === 0 ? EXERCISE_1 : EXERCISE_2,
        position: index,
        substituted: false,
        substitutionReason: null,
        painFlag: false,
        notes: null,
        setLogs: [
          {
            id: newOperationId(),
            exerciseLogId: id,
            setNumber: 1,
            isWarmup: false,
            completed: false,
            side: "both" as const,
            loadKg: null,
            addedLoadKg: null,
            assistedLoadKg: null,
            bodyweightKg: null,
            reps: null,
            durationSeconds: null,
            distanceM: null,
            speedKmh: null,
            inclinePct: null,
            rir: null,
            rpe: null,
            effortScale: null,
            entryUnit: null,
            completedAt: null,
          },
        ],
      })),
    },
    todayPlan: {
      cycleId: newOperationId(),
      cycleStartsOn: "2026-08-24",
      progress: { sessionsDone: 0, streakWeeks: 0 },
      date: "2026-09-01",
      dayOffset: 8,
      workoutDayId: newOperationId(),
      name: "Upper A",
      isRest: false,
      estimatedMinutes: 55,
      notes: null,
      groups: [
        {
          id: GROUP_ID,
          kind: "superset" as const,
          label: "A",
          rounds: 3,
          restSecondsAfter: 180,
          position: 0,
        },
      ],
      plannedExercises: [
        plannedRow({
          id: PLAN_ROW_1,
          exerciseId: EXERCISE_1,
          position: 0,
          groupPosition: 0,
          restSeconds: 240,
        }),
        plannedRow({
          id: PLAN_ROW_2,
          exerciseId: EXERCISE_2,
          position: 1,
          groupPosition: 1,
          restSeconds: 90,
        }),
      ],
    },
    exerciseNames: [
      {
        id: EXERCISE_1,
        name: "Bench Press",
        modality: "strength",
        laterality: "bilateral",
        substitutionFor: [],
        mediaGifPath: null,
        mediaImagePath: null,
      },
      {
        id: EXERCISE_2,
        name: "Barbell Row",
        modality: "strength",
        laterality: "bilateral",
        substitutionFor: [],
        mediaGifPath: null,
        mediaImagePath: null,
      },
      {
        id: REPLACEMENT,
        name: "Floor Press",
        modality: "strength",
        laterality: "bilateral",
        substitutionFor: [EXERCISE_1],
        mediaGifPath: null,
        mediaImagePath: null,
      },
    ],
    preferences: {
      unitSystem: "imperial" as const,
      effortScale: "rir" as const,
      bodyweightKg: null,
      bodyweightRecordedOn: null,
      restTimerDefaultSeconds: DEFAULT_REST,
      wakeLockEnabled: true,
    },
  };
}

function op(
  seq: number,
  kind: PendingOp["kind"],
  entityId: string,
  payload: unknown = {},
): PendingOp {
  return {
    seq,
    opId: newOperationId(),
    kind,
    queueGroup: `session:${entityId}`,
    entityId,
    payload,
    createdAt: seq,
    status: "pending",
    attempts: 0,
    lastError: null,
    lastAttemptAt: null,
  } as PendingOp;
}

/**
 * One snapshot, projected — and the base returned alongside it.
 *
 * `snapshot()` mints fresh ids on every call, so a case that wants to compare
 * before against after has to hold onto the object it projected rather than
 * building a second one. The first draft of the plan-link test did the latter
 * and compared set ids between two different workouts.
 */
function projected(ops: PendingOp[]) {
  const base = snapshot();
  return {
    before: structuredClone(base.activeSession!),
    plan: base.todayPlan,
    session: projectPendingOps(base.activeSession!, ops),
  };
}

describe("projecting a queued substitution", () => {
  it("swaps the exercise and records that it was substituted", () => {
    const { session } = projected([
      op(1, "substitute_exercise", LOG_1, { exerciseId: REPLACEMENT }),
    ]);

    expect(session.exerciseLogs[0]?.exerciseId).toBe(REPLACEMENT);
    expect(session.exerciseLogs[0]?.substituted).toBe(true);
  });

  /**
   * Guard (a): the plan link survives.
   *
   * The log keeps its id, its position, its sets and its `plannedExerciseId`, so
   * everything downstream that reads the plan row still reads the ORIGINAL one —
   * 240 seconds of rest and a 20 kg assist, not the profile default and nothing.
   */
  it("keeps the log bound to the plan row it replaced", () => {
    const { before, plan, session } = projected([
      op(1, "substitute_exercise", LOG_1, { exerciseId: REPLACEMENT }),
    ]);
    const log = session.exerciseLogs[0]!;
    const original = before.exerciseLogs[0]!;

    expect(log.id).toBe(original.id);
    expect(log.plannedExerciseId).toBe(PLAN_ROW_1);
    expect(log.position).toBe(original.position);
    expect(log.setLogs.map((set) => set.id)).toEqual(
      original.setLogs.map((set) => set.id),
    );

    expect(plannedExerciseFor(plan, log)?.id).toBe(PLAN_ROW_1);
    expect(plannedExerciseFor(plan, log)?.targetAssistedLoadKg).toBe("20.00");
    // Zero, because a partner follows in the group — the group's own rest is
    // owed after the last of them, not between.
    expect(restSecondsFor({ plan, log, defaultRestSeconds: DEFAULT_REST })).toBe(0);
  });

  /**
   * Guard (b): the fallback-ordering guard, and the reason this file exists.
   *
   * `plannedExerciseFor` matches on `plannedExerciseId` first and falls back to
   * `exerciseId` — correct for an exercise added mid-workout, which has no plan
   * row at all. Substituting log 1 to the exercise that plan row 2 names makes
   * that fallback lethal: a projection that dropped `plannedExerciseId` would
   * have log 1 silently bind row 2, taking row 2's rest and row 2's group
   * position with it. Only this test keeps that jump dead.
   */
  it("still binds its own plan row after substituting to another row's exercise", () => {
    const { plan, session } = projected([
      op(1, "substitute_exercise", LOG_1, { exerciseId: EXERCISE_2 }),
    ]);
    const log = session.exerciseLogs[0]!;

    expect(log.exerciseId).toBe(EXERCISE_2);
    expect(plannedExerciseFor(plan, log)?.id).toBe(PLAN_ROW_1);
    expect(plannedExerciseFor(plan, log)?.id).not.toBe(PLAN_ROW_2);
    expect(plannedExerciseFor(plan, log)?.restSeconds).toBe(240);
  });

  /**
   * Guard (c): the superset stays a superset.
   *
   * `blocksFor` resolves the group through the plan row, so a lost link would
   * split the block and drop the partner labels — mid-workout, on the screen the
   * user is looking at.
   */
  it("keeps the superset grouped, labelled and resting zero between partners", () => {
    const { plan, session } = projected([
      op(1, "substitute_exercise", LOG_1, { exerciseId: REPLACEMENT }),
    ]);

    const blocks = blocksFor({ session, plan });

    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.group?.id).toBe(GROUP_ID);
    expect(blocks[0]?.label).toBe("A");
    expect(blocks[0]?.entries.map((entry) => entry.partnerLabel)).toEqual(["A1", "A2"]);
    expect(
      restSecondsFor({
        plan,
        log: blocks[0]!.entries[0]!.log,
        defaultRestSeconds: DEFAULT_REST,
      }),
    ).toBe(0);
  });

  /**
   * The server's own behaviour, pinned — and the place the obvious code is wrong.
   *
   * `substituteExercise` passes `substitutionReason: payload.reason` straight to
   * Drizzle, which OMITS an `undefined` value from the SET clause. So an absent
   * reason leaves whatever reason is already on the row. A projection written as
   * `payload.reason ?? null` would clear it, and the two would disagree about the
   * same row until a drain replaced this answer with the server's.
   */
  it("leaves an existing reason alone when the payload names none", () => {
    const base = snapshot();
    base.activeSession!.exerciseLogs[0]!.substituted = true;
    base.activeSession!.exerciseLogs[0]!.substitutionReason = "Rack was taken";

    const session = projectPendingOps(base.activeSession!, [
      op(1, "substitute_exercise", LOG_1, { exerciseId: REPLACEMENT }),
    ]);

    expect(session.exerciseLogs[0]?.substitutionReason).toBe("Rack was taken");
  });

  it("records the reason when the payload carries one", () => {
    const { session } = projected([
      op(1, "substitute_exercise", LOG_1, {
        exerciseId: REPLACEMENT,
        reason: "Shoulder felt off",
      }),
    ]);

    expect(session.exerciseLogs[0]?.substitutionReason).toBe("Shoulder felt off");
  });

  it("lets the later substitution win over the one handed to it first", () => {
    const { session } = projected([
      op(2, "substitute_exercise", LOG_1, { exerciseId: REPLACEMENT }),
      op(1, "substitute_exercise", LOG_1, { exerciseId: EXERCISE_2 }),
    ]);

    expect(session.exerciseLogs[0]?.exerciseId).toBe(REPLACEMENT);
  });

  it("records the moment the swap was made, as the operation stamped it", () => {
    const { session } = projected([
      op(1, "substitute_exercise", LOG_1, {
        exerciseId: REPLACEMENT,
        substitutedAt: "2026-12-13T15:04:05.000Z",
      }),
    ]);

    expect(session.exerciseLogs[0]?.substitutedAt).toBe("2026-12-13T15:04:05.000Z");
  });

  it("moves the moment forward on a second swap of the same exercise", () => {
    const { session } = projected([
      op(1, "substitute_exercise", LOG_1, {
        exerciseId: REPLACEMENT,
        substitutedAt: "2026-12-13T15:04:05.000Z",
      }),
      op(2, "substitute_exercise", LOG_1, {
        exerciseId: EXERCISE_2,
        substitutedAt: "2026-12-13T15:09:00.000Z",
      }),
    ]);

    expect(session.exerciseLogs[0]?.exerciseId).toBe(EXERCISE_2);
    expect(session.exerciseLogs[0]?.substitutedAt).toBe("2026-12-13T15:09:00.000Z");
  });

  /**
   * A swap queued by a build that stamped no moment has none to project. Null
   * reads as swapped before every tick, which carries nothing from the old
   * exercise; a guessed moment could carry its weight.
   */
  it("projects no moment for a queued swap that carries none", () => {
    const base = snapshot();
    base.activeSession!.exerciseLogs[0]!.substituted = true;
    base.activeSession!.exerciseLogs[0]!.substitutedAt = "2026-12-13T15:00:00.000Z";

    const session = projectPendingOps(base.activeSession!, [
      op(1, "substitute_exercise", LOG_1, { exerciseId: REPLACEMENT }),
    ]);

    expect(session.exerciseLogs[0]?.substitutedAt).toBeNull();
  });

  it("skips an operation whose exercise log is not in this session", () => {
    const { session } = projected([
      op(1, "substitute_exercise", newOperationId(), { exerciseId: REPLACEMENT }),
    ]);

    expect(session.exerciseLogs[0]?.exerciseId).toBe(EXERCISE_1);
    expect(session.exerciseLogs[0]?.substituted).toBe(false);
  });

  /** The snapshot React is holding is never mutated underneath it. */
  it("does not write the swap onto the snapshot it was given", () => {
    const base = snapshot();

    projectPendingOps(base.activeSession!, [
      op(1, "substitute_exercise", LOG_1, { exerciseId: REPLACEMENT }),
    ]);

    expect(base.activeSession?.exerciseLogs[0]?.exerciseId).toBe(EXERCISE_1);
    expect(base.activeSession?.exerciseLogs[0]?.substituted).toBe(false);
  });
});
