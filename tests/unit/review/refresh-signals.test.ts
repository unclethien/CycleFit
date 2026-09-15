import { describe, expect, it } from "vitest";
import { uuidv7 } from "uuidv7";

import type {
  ReviewCycleInput,
  ReviewExerciseLogInput,
  ReviewPlannedExerciseInput,
  ReviewSessionInput,
} from "@/domain/metrics/inputs";
import { skippedSessionsByExercise } from "@/domain/review/refresh-signals";

/**
 * What counts as avoiding an exercise, and what does not.
 *
 * The whole weight of this signal is that two skips out of four sessions can
 * make the review offer to replace a movement. So the cases that must NOT
 * reach it are the point: work a time budget set aside was never asked for,
 * and an exercise the user swapped was still trained.
 */

const DAY_ID = uuidv7();
const SQUAT = uuidv7();
const PUSH_UP = uuidv7();
const PLANK = uuidv7();
const SQUAT_SLOT = uuidv7();
const PUSH_UP_SLOT = uuidv7();
const PLANK_SLOT = uuidv7();
const SQUAT_LOG = uuidv7();

function plannedSlot(
  id: string,
  exerciseId: string,
  position: number,
): ReviewPlannedExerciseInput {
  return {
    id,
    exerciseId,
    position,
    name: `Slot ${position}`,
    modality: "strength",
    targetMuscleSlugs: ["quadriceps"],
    targets: {
      sets: 3,
      repMin: 5,
      repMax: 5,
      targetDurationSeconds: null,
      progressionStrategy: "linear",
    },
    plannedSets: null,
  };
}

function frozenSlot(
  id: string,
  exerciseId: string,
  position: number,
  exerciseLogId: string | null,
) {
  return {
    id,
    exerciseId,
    exerciseLogId,
    name: `Slot ${position}`,
    modality: "strength",
    position,
    groupId: null,
    groupPosition: null,
    sets: 3,
    plannedSets: null,
    repMin: 5,
    repMax: 5,
    targetLoadKg: "100",
    targetRir: null,
    targetRpe: null,
    targetDurationSeconds: null,
    targetDistanceM: null,
    targetAssistedLoadKg: null,
    restSeconds: 60,
    progressionStrategy: "linear",
    note: null,
    workingSets: [1, 2, 3].map((setNumber) => ({ setNumber, sides: ["both"] })),
  };
}

/** The squat performed; the push-up and the plank untouched. */
function squatLog(): ReviewExerciseLogInput {
  return {
    id: SQUAT_LOG,
    plannedExerciseId: SQUAT_SLOT,
    exerciseId: SQUAT,
    substituted: false,
    painFlag: false,
    sets: [1, 2, 3].map((setNumber) => ({
      setNumber,
      isWarmup: false,
      completed: true,
      loadKg: 100,
      addedLoadKg: null,
      assistedLoadKg: null,
      reps: 5,
      durationSeconds: null,
      rir: 2,
      rpe: null,
    })),
  };
}

function cycleWith(session: ReviewSessionInput): ReviewCycleInput {
  return {
    startsOn: "2026-08-24",
    endsOn: "2026-09-06",
    timeZone: "America/Chicago",
    days: [
      {
        id: DAY_ID,
        dayOffset: 0,
        isRest: false,
        estimatedMinutes: 55,
        plannedExercises: [
          plannedSlot(SQUAT_SLOT, SQUAT, 0),
          plannedSlot(PUSH_UP_SLOT, PUSH_UP, 1),
          plannedSlot(PLANK_SLOT, PLANK, 2),
        ],
      },
    ],
    sessions: [session],
    checkins: [],
    records: 0,
  };
}

function session(startContext?: unknown): ReviewSessionInput {
  return {
    id: uuidv7(),
    workoutDayId: DAY_ID,
    status: "completed",
    startedAt: "2026-08-25T17:00:00Z",
    completedAt: "2026-08-25T18:00:00Z",
    exerciseLogs: [squatLog()],
    ...(startContext === undefined ? {} : { startContext }),
  };
}

/** The whole day frozen, with the plank set aside for a 25-minute version. */
function shorterContext() {
  return {
    version: 2,
    cycleId: uuidv7(),
    workoutDayId: uuidv7(),
    planRevision: 0,
    plannedFor: "2026-08-25",
    name: "Shortened day",
    groups: [],
    acceptedSlotIds: [SQUAT_SLOT, PUSH_UP_SLOT],
    baseSlots: [
      frozenSlot(SQUAT_SLOT, SQUAT, 0, SQUAT_LOG),
      frozenSlot(PUSH_UP_SLOT, PUSH_UP, 1, uuidv7()),
      frozenSlot(PLANK_SLOT, PLANK, 2, null),
    ],
    timeBudget: {
      budgetMinutes: 25,
      selectorVersion: 1,
      protectionPolicyVersion: 1,
      durationEstimatorVersion: 1,
      proof: "proof.signature",
      baseEstimatedMinutes: 40,
      acceptedEstimatedMinutes: 24,
      retainedUnitIds: [SQUAT_SLOT, PUSH_UP_SLOT],
      deferredUnitIds: [PLANK_SLOT],
    },
  };
}

describe("skipped sessions", () => {
  it("counts every planned slot the session ticked nothing for", () => {
    const skipped = skippedSessionsByExercise(cycleWith(session()));

    expect(skipped.get(SQUAT)).toBeUndefined();
    expect(skipped.get(PUSH_UP)).toBe(1);
    expect(skipped.get(PLANK)).toBe(1);
  });

  it("never counts work a time budget deferred", () => {
    const skipped = skippedSessionsByExercise(cycleWith(session(shorterContext())));

    // The plank was never asked for; the push-up was accepted and left undone.
    expect(skipped.get(PLANK)).toBeUndefined();
    expect(skipped.get(PUSH_UP)).toBe(1);
    expect(skipped.get(SQUAT)).toBeUndefined();
  });

  it("reads an ordinary frozen plan exactly as it did before", () => {
    const { timeBudget: _budget, ...context } = shorterContext();
    const ordinary = {
      ...context,
      version: 1,
      acceptedSlotIds: [SQUAT_SLOT, PUSH_UP_SLOT, PLANK_SLOT],
      baseSlots: context.baseSlots.map((slot) =>
        slot.exerciseLogId === null ? { ...slot, exerciseLogId: uuidv7() } : slot,
      ),
    };

    const skipped = skippedSessionsByExercise(cycleWith(session(ordinary)));

    expect(skipped.get(PUSH_UP)).toBe(1);
    expect(skipped.get(PLANK)).toBe(1);
  });

  it("ignores a context this build cannot read", () => {
    const skipped = skippedSessionsByExercise(
      cycleWith(session({ version: 7, baseSlots: [], acceptedSlotIds: [] })),
    );

    expect(skipped.get(PLANK)).toBe(1);
  });
});
