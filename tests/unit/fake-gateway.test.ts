import { describe, expect, it } from "vitest";

import type { PreviousCyclePromptData } from "@/domain/planning/contract";
import { validateFirstCycle } from "@/domain/planning/validate-first-cycle";
import { FakeGateway } from "@/server/ai/gateway/fake-gateway";
import { exerciseMediaAnalysisSchema } from "@/server/ai/schemas/media-analysis";
import {
  planDraftExerciseSchema,
  planDraftSchema,
} from "@/server/ai/schemas/plan-draft";
import type {
  AiResult,
  CoachActionOffer,
  MediaAnalysisInput,
  PlanCandidate,
  PlanGenerationInput,
  PlannerProfile,
} from "@/server/ai/gateway/types";
import type {
  AiRunWriter,
  FinishRunInput,
  StartRunInput,
} from "@/server/repositories/ai-runs";
import {
  COACH_OPTION_ID,
  coachOffers,
  coachReplyInput,
} from "../fixtures/coach-reply-input";

/**
 * The fake is what every test and every `ENABLE_AI=false` dev session plans
 * from, so these pin the four properties the rest of the app leans on:
 * determinism, never inventing an action outside the allowed set, emitting a
 * first cycle the safety gates actually accept, and recording every attempt as
 * a run — including the attempts it is told to fail.
 */

const STARTS_ON = "2026-09-07";

const allowedActions: PlanGenerationInput["allowedActions"] = [
  {
    id: "action-1",
    exerciseId: "00000000-0000-4000-8000-000000000001",
    kind: "increase_load",
    description: "Add 2.5kg",
  },
  {
    id: "action-2",
    exerciseId: "00000000-0000-4000-8000-000000000002",
    kind: "hold",
    description: "Repeat last week's targets",
  },
];

const candidates: PlanCandidate[] = [
  {
    exerciseId: "00000000-0000-4000-8000-000000000001",
    name: "Barbell Bench Press",
    modality: "strength",
    laterality: "bilateral",
    difficulty: "beginner",
    patternSlug: "horizontal-push",
    equipmentSlug: "barbell",
  },
  {
    exerciseId: "00000000-0000-4000-8000-000000000002",
    name: "Barbell Row",
    modality: "strength",
    laterality: "bilateral",
    difficulty: "beginner",
    patternSlug: "horizontal-pull",
    equipmentSlug: "barbell",
  },
  {
    exerciseId: "00000000-0000-4000-8000-000000000003",
    name: "Back Squat",
    modality: "strength",
    laterality: "bilateral",
    difficulty: "beginner",
    patternSlug: "knee-dominant",
    equipmentSlug: "barbell",
  },
];

const profile: PlannerProfile = {
  goal: "Build strength",
  experience: "beginner",
  availableDays: [1, 3, 5],
  maxWorkoutMinutes: 60,
  effortScale: "rir",
  noveltyPreference: "balanced",
  unitSystem: "metric",
  restrictions: [],
};

const input: PlanGenerationInput = {
  userId: "user-1",
  cycleReviewId: null,
  startsOn: STARTS_ON,
  profile,
  candidates,
  allowedActions: [],
};

/** A later cycle: there is a review to adapt from, and the engine has moves. */
const laterCycle: PlanGenerationInput = {
  ...input,
  cycleReviewId: "review-1",
  allowedActions,
};

/** The payload of a call that was supposed to succeed. */
function dataOf<T>(result: AiResult<T>): T {
  if (result.outcome !== "ok") {
    throw new Error(`expected an ok result, got ${result.outcome}`);
  }
  return result.data;
}

/** An in-memory `ai_runs`, so the run contract is testable without Postgres. */
function recorder(): AiRunWriter & {
  started: StartRunInput[];
  finished: (FinishRunInput & { runId: string })[];
} {
  const started: StartRunInput[] = [];
  const finished: (FinishRunInput & { runId: string })[] = [];

  return {
    started,
    finished,
    startRun(run) {
      started.push(run);
      return Promise.resolve(`run-${String(started.length)}`);
    },
    finishRun(runId, run) {
      finished.push({ ...run, runId });
      return Promise.resolve();
    },
  };
}

describe("FakeGateway.generateWorkoutPlan", () => {
  it("returns a 14-day draft in an AiResult envelope", async () => {
    const gateway = new FakeGateway();
    const result = await gateway.generateWorkoutPlan(input);

    expect(result.outcome).toBe("ok");
    expect(dataOf(result).days).toHaveLength(14);
    expect(dataOf(result).schemaVersion).toBe(2);
    expect(result.runId).toMatch(/^fake-plan-/);
    // No model was resolved because no model was called.
    expect(result.resolvedModel).toBeNull();
    expect(result.repaired).toBe(false);
  });

  it("emits a first cycle the schema and the gates both accept", async () => {
    const gateway = new FakeGateway();
    const plan = dataOf(await gateway.generateWorkoutPlan(input));

    expect(planDraftSchema.safeParse(plan).success).toBe(true);

    let counter = 0;
    const gated = validateFirstCycle(plan, {
      startsOn: STARTS_ON,
      profile,
      candidatesById: new Map(
        candidates.map((candidate) => [candidate.exerciseId, candidate]),
      ),
      userEquipmentSlugs: new Set(["barbell"]),
      restrictedPatternSlugs: new Set(),
      restrictedExerciseIds: new Set(),
      newId: () => {
        counter += 1;
        return `00000000-0000-4000-9000-${String(counter).padStart(12, "0")}`;
      },
    });

    if (!gated.ok) expect(gated.errors).toEqual([]);
    expect(gated.ok).toBe(true);
  });

  it("plans a first cycle only on the days the user offered", async () => {
    const gateway = new FakeGateway();
    const plan = dataOf(await gateway.generateWorkoutPlan(input));

    // 2026-09-07 is a Monday, so offsets 0, 2 and 4 are the offered weekdays.
    const training = plan.days.filter((day) => !day.isRest).map((day) => day.dayOffset);

    expect(training).toEqual([0, 2, 4, 7, 9, 11]);
  });

  it("only ever selects actions from the allowed set", async () => {
    const gateway = new FakeGateway();
    const plan = dataOf(await gateway.generateWorkoutPlan(laterCycle));

    const allowedIds = new Set(allowedActions.map((action) => action.id));
    const used = plan.days
      .flatMap((day) => day.exercises)
      .map((exercise) => exercise.allowedActionId);

    expect(used.length).toBeGreaterThan(0);
    for (const id of used) expect(id !== null && allowedIds.has(id)).toBe(true);
  });

  it("leaves a first cycle's exercises unattached to any action", async () => {
    // Cycle one has no history, so there is no engine-approved move to cite.
    const gateway = new FakeGateway();
    const plan = dataOf(await gateway.generateWorkoutPlan(input));

    const used = plan.days.flatMap((day) => day.exercises);
    expect(used.length).toBeGreaterThan(0);
    expect(used.every((exercise) => exercise.allowedActionId === null)).toBe(true);
  });

  it("is deterministic for the same input", async () => {
    const gateway = new FakeGateway();
    const [first, second] = await Promise.all([
      gateway.generateWorkoutPlan(input),
      gateway.generateWorkoutPlan(laterCycle),
    ]);

    expect(await gateway.generateWorkoutPlan(input)).toEqual(first);
    expect(await gateway.generateWorkoutPlan(laterCycle)).toEqual(second);
  });

  it("produces rest days with no exercises", async () => {
    const gateway = new FakeGateway();

    for (const request of [input, laterCycle]) {
      const plan = dataOf(await gateway.generateWorkoutPlan(request));

      for (const day of plan.days) {
        if (day.isRest) expect(day.exercises).toHaveLength(0);
        else expect(day.exercises.length).toBeGreaterThan(0);
      }
    }
  });

  it("falls back to all rest days when the engine allows nothing", async () => {
    const gateway = new FakeGateway();
    const plan = dataOf(
      await gateway.generateWorkoutPlan({ ...laterCycle, allowedActions: [] }),
    );

    expect(plan.days.every((day) => day.isRest)).toBe(true);
  });
});

/**
 * A reviewed fortnight to adapt: one grouped training day whose two exercises
 * are offered a move and a hold, one rest day, and one exercise the engine
 * offered nothing for.
 */
const previousCycle: PreviousCyclePromptData = {
  days: [
    {
      dayOffset: 0,
      name: "Lower",
      isRest: false,
      groups: [
        {
          id: "group-a",
          kind: "superset",
          label: "A",
          rounds: 3,
          restSecondsAfter: 90,
        },
      ],
      exercises: [
        {
          exerciseId: candidates[0]!.exerciseId,
          name: "Barbell Bench Press",
          sets: 3,
          repMin: 5,
          repMax: 8,
          targetDurationSeconds: null,
          targetRir: 2,
          targetRpe: null,
          restSeconds: 150,
          progressionStrategy: "double_progression",
          groupId: "group-a",
          status: "up",
          offeredActions: [
            {
              id: "action-up",
              kind: "increase_repetitions",
              proposed: { sets: 3, repMin: 6, repMax: 9, targetDurationSeconds: null },
            },
          ],
        },
        {
          exerciseId: candidates[1]!.exerciseId,
          name: "Barbell Row",
          sets: 3,
          repMin: 8,
          repMax: 12,
          targetDurationSeconds: null,
          targetRir: 2,
          targetRpe: null,
          restSeconds: 120,
          progressionStrategy: "double_progression",
          groupId: "group-a",
          status: "hold",
          offeredActions: [{ id: "action-hold", kind: "keep", proposed: null }],
        },
      ],
    },
    { dayOffset: 1, name: "Rest", isRest: true, groups: [], exercises: [] },
    {
      dayOffset: 2,
      name: "Upper",
      isRest: false,
      groups: [],
      exercises: [
        {
          exerciseId: candidates[2]!.exerciseId,
          name: "Back Squat",
          sets: 4,
          repMin: null,
          repMax: null,
          targetDurationSeconds: 45,
          targetRir: 1,
          targetRpe: null,
          restSeconds: 60,
          progressionStrategy: "manual",
          groupId: null,
          status: "off",
          offeredActions: [],
        },
      ],
    },
  ],
};

const reviewedCycle: PlanGenerationInput = {
  ...laterCycle,
  review: {
    window: { startsOn: "2026-08-24", endsOn: "2026-09-06" },
    adherencePct: 83,
    setCompletionPct: 91,
    completedWorkouts: 5,
    scheduledWorkouts: 6,
    records: 1,
    missingData: [],
    inspiration: [],
    refresh: [],
    previousCycle,
    previousWeeksDiffer: false,
  },
};

/** The same review, with one exercise the inbox has approved. */
const INSPIRATION_OFFER = {
  actionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa9",
  exerciseId: "00000000-0000-4000-8000-000000000009",
  name: "Sissy Squat",
  sets: 2,
  repMin: 8,
  repMax: 12,
};

const reviewedWithInspiration: PlanGenerationInput = {
  ...reviewedCycle,
  review: { ...reviewedCycle.review!, inspiration: [INSPIRATION_OFFER] },
};

describe("FakeGateway in review mode", () => {
  it("reproduces the week it was shown and repeats it", async () => {
    const plan = dataOf(await new FakeGateway().generateWorkoutPlan(reviewedCycle));
    const [pairing] = previousCycle.days[0]!.groups;

    // The block the review carries is one week, so the answer is that week and
    // the week again seven days later — the two steps the real gateway takes
    // around a model. Only a group id may differ between them, because ids are
    // unique across the fortnight.
    expect(
      plan.days.map((day) => [day.dayOffset, day.name, day.isRest, day.groups]),
    ).toEqual([
      [0, "Lower", false, [pairing]],
      [1, "Rest", true, []],
      [2, "Upper", false, []],
      [7, "Lower", false, [{ ...pairing!, id: `${pairing!.id}~2` }]],
      [8, "Rest", true, []],
      [9, "Upper", false, []],
    ]);
    expect(plan.days.map((day) => day.exercises.map((row) => row.exerciseId))).toEqual([
      [candidates[0]!.exerciseId, candidates[1]!.exerciseId],
      [],
      [candidates[2]!.exerciseId],
      [candidates[0]!.exerciseId, candidates[1]!.exerciseId],
      [],
      [candidates[2]!.exerciseId],
    ]);
  });

  it("applies the first action each exercise was offered and nothing else", async () => {
    const plan = dataOf(await new FakeGateway().generateWorkoutPlan(reviewedCycle));
    const [moved, held] = plan.days[0]?.exercises ?? [];

    // The action proposes a rep range, so the rep range moves and the rest of
    // the row is repeated exactly.
    expect(moved).toMatchObject({
      allowedActionId: "action-up",
      sets: 3,
      repMin: 6,
      repMax: 9,
      targetDurationSeconds: null,
      targetRir: 2,
      targetRpe: null,
      restSeconds: 150,
      progressionStrategy: "double_progression",
      groupId: "group-a",
      sourceType: "progression",
      explanation: 'Fake plan: applying "increase_repetitions".',
    });

    // A hold proposes nothing, so nothing moves and the row is not a
    // progression however it is labelled.
    expect(held).toMatchObject({
      allowedActionId: "action-hold",
      sets: 3,
      repMin: 8,
      repMax: 12,
      sourceType: "established",
      explanation: 'Fake plan: applying "keep".',
    });
  });

  it("adds the inbox's first approved exercise to the first training day", async () => {
    const plan = dataOf(
      await new FakeGateway().generateWorkoutPlan(reviewedWithInspiration),
    );
    const added = plan.days[0]?.exercises.at(-1);

    expect(plan.days[0]?.exercises).toHaveLength(3);
    expect(added).toMatchObject({
      exerciseId: INSPIRATION_OFFER.exerciseId,
      allowedActionId: INSPIRATION_OFFER.actionId,
      sets: 2,
      repMin: 8,
      repMax: 12,
      targetDurationSeconds: null,
      sourceType: "inspiration",
      explanation: 'Fake plan: adding "Sissy Squat" from your inbox.',
    });
    // The offer is added once, not once per training day.
    expect(plan.days[2]?.exercises).toHaveLength(1);
    expect(planDraftExerciseSchema.safeParse(added).success).toBe(true);
  });

  it("adds nothing when the inbox has nothing approved", async () => {
    const plan = dataOf(await new FakeGateway().generateWorkoutPlan(reviewedCycle));

    expect(
      plan.days.flatMap((day) => day.exercises).map((row) => row.sourceType),
    ).not.toContain("inspiration");
  });

  it("forges an inspiration row for an exercise nobody offered", async () => {
    const plan = dataOf(
      await new FakeGateway({ failWith: "forged_inspiration" }).generateWorkoutPlan(
        reviewedWithInspiration,
      ),
    );
    const forged = plan.days[0]?.exercises.at(-1);

    // The offer's own action id on a different exercise: the schema accepts it
    // and only the gate that checks the approved set can refuse it.
    expect(forged).toMatchObject({
      allowedActionId: INSPIRATION_OFFER.actionId,
      sourceType: "inspiration",
    });
    expect(forged?.exerciseId).not.toBe(INSPIRATION_OFFER.exerciseId);
    expect(candidates.map((candidate) => candidate.exerciseId)).toContain(
      forged?.exerciseId,
    );
    expect(planDraftExerciseSchema.safeParse(forged).success).toBe(true);
  });

  it("keeps an exercise the engine offered no move for, citing no action", async () => {
    const plan = dataOf(await new FakeGateway().generateWorkoutPlan(reviewedCycle));

    expect(plan.days[2]?.exercises[0]).toMatchObject({
      allowedActionId: null,
      sets: 4,
      targetDurationSeconds: 45,
      sourceType: "established",
      explanation: "Fake plan: kept as it was.",
    });
  });

  it("never carries an RPE target, whatever scale the profile still stores", async () => {
    const plan = dataOf(
      await new FakeGateway().generateWorkoutPlan({
        ...reviewedCycle,
        profile: { ...profile, effortScale: "rpe" },
      }),
    );

    expect(plan.days[0]?.exercises[0]).toMatchObject({ targetRpe: null });
  });

  it("still deals the actions round-robin when no previous cycle came with them", async () => {
    // `laterCycle` has actions and no review block: the older callers that
    // only assemble an action list keep the plan they always got.
    const plan = dataOf(await new FakeGateway().generateWorkoutPlan(laterCycle));

    expect(plan.days).toHaveLength(14);
    expect(plan.days.filter((day) => !day.isRest).length).toBeGreaterThan(0);
  });

  it("is deterministic for the same review", async () => {
    const gateway = new FakeGateway();

    expect(await gateway.generateWorkoutPlan(reviewedCycle)).toEqual(
      await gateway.generateWorkoutPlan(reviewedCycle),
    );
  });
});

describe("FakeGateway failure seams", () => {
  it("reports an unparseable response as a validation failure", async () => {
    const gateway = new FakeGateway({ failWith: "zod" });
    const result = await gateway.generateWorkoutPlan(input);

    expect(result.outcome).toBe("failed_validation");
    expect(result.data).toBeNull();
    expect(result.runId).toMatch(/^fake-plan-/);
  });

  it("reports a timeout and a transport error as themselves", async () => {
    for (const [fault, outcome] of [
      ["timeout", "timeout"],
      ["error", "failed_error"],
    ] as const) {
      const result = await new FakeGateway({ failWith: fault }).generateWorkoutPlan(
        input,
      );

      expect(result.outcome).toBe(outcome);
      expect(result.data).toBeNull();
    }
  });

  it("can answer with a plan naming an exercise nobody was offered", async () => {
    // The call succeeds and the JSON is well formed; only the gates can catch
    // this, which is the point of being able to produce it.
    const gateway = new FakeGateway({ failWith: "outside_pool" });
    const plan = dataOf(await gateway.generateWorkoutPlan(input));

    expect(planDraftSchema.safeParse(plan).success).toBe(true);

    const offered = new Set(candidates.map((candidate) => candidate.exerciseId));
    const named = plan.days.flatMap((day) =>
      day.exercises.map((exercise) => exercise.exerciseId),
    );

    expect(named.some((id) => !offered.has(id))).toBe(true);
  });

  it("can ask for one more set than the action it cites allows", async () => {
    // Well-formed and honest about which action it took, and still over the
    // cap: only the progression gate can refuse this one.
    const gateway = new FakeGateway({ failWith: "over_cap" });
    const plan = dataOf(await gateway.generateWorkoutPlan(reviewedCycle));

    const [bumped, untouched] = plan.days[0]?.exercises ?? [];
    expect(bumped).toMatchObject({ allowedActionId: "action-up", sets: 4 });
    expect(untouched).toMatchObject({ allowedActionId: "action-hold", sets: 3 });
  });
});

describe("FakeGateway run recording", () => {
  it("opens a run before the call and closes it as succeeded", async () => {
    const runs = recorder();
    const result = await new FakeGateway({ runs }).generateWorkoutPlan(input);

    expect(runs.started).toEqual([
      {
        userId: input.userId,
        task: "plan_generation",
        requestedModel: "planner",
        schemaVersion: 2,
        exclusive: true,
        requestId: undefined,
      },
    ]);
    expect(result.runId).toBe("run-1");
    expect(runs.finished).toHaveLength(1);
    expect(runs.finished[0]?.status).toBe("succeeded");
    expect(runs.finished[0]?.runId).toBe("run-1");
  });

  it("closes a failed call too, so a timeout is not silence", async () => {
    const runs = recorder();
    const result = await new FakeGateway({
      runs,
      failWith: "timeout",
    }).generateWorkoutPlan(input);

    expect(result.outcome).toBe("timeout");
    expect(runs.started).toHaveLength(1);
    expect(runs.finished[0]?.status).toBe("timeout");
  });

  it("counts the validation error that made a response unusable", async () => {
    const runs = recorder();
    await new FakeGateway({ runs, failWith: "zod" }).generateWorkoutPlan(input);

    expect(runs.finished[0]?.status).toBe("failed_validation");
    expect(runs.finished[0]?.validationErrorCount).toBe(1);
  });
});

describe("FakeGateway.createEmbeddings", () => {
  it("returns one vector per input text, with matching metadata", async () => {
    const gateway = new FakeGateway();
    const data = dataOf(
      await gateway.createEmbeddings({ texts: ["barbell squat", "romanian deadlift"] }),
    );

    expect(data.embeddings).toHaveLength(2);
    for (const vector of data.embeddings) {
      expect(vector).toHaveLength(data.dimensions);
    }
    expect(data.model).toBe("fake-embedding-v1");
  });

  it("gives identical text identical vectors, and different text different ones", async () => {
    const gateway = new FakeGateway();
    const data = dataOf(
      await gateway.createEmbeddings({
        texts: ["front squat", "front squat", "bench press"],
      }),
    );

    const [a, b, c] = data.embeddings;
    expect(a).toEqual(b);
    expect(a).not.toEqual(c);
  });
});

describe("FakeGateway other operations", () => {
  it("summarizes a workout without calling a model", async () => {
    const gateway = new FakeGateway();
    const result = await gateway.summarizeWorkout({
      workoutSessionId: "session-1",
      metrics: { totalVolumeKg: 4200 },
    });

    expect(dataOf(result).headline).toBeTruthy();
    expect(result.resolvedModel).toBeNull();
  });
});

/**
 * The analysis the inbox reads when there is no model.
 *
 * It is the AI-on journeys' stand-in for a vision model, so the properties that
 * matter are the ones those journeys lean on: the user's own title comes back
 * as the exercise name, so a test decides what the clip shows by typing it; an
 * image is never given a segment, because it has no timeline to cite; and every
 * answer parses against the same schema a real answer must.
 */
const mediaInput: MediaAnalysisInput = {
  userId: "user-1",
  inspirationId: "inspiration-1",
  media: { kind: "video", mime: "video/mp4", durationSeconds: 18 },
  frames: [{ mime: "image/jpeg", base64: "ZnJhbWU", atSeconds: 4 }],
  title: null,
  notes: null,
};

const photoInput: MediaAnalysisInput = {
  ...mediaInput,
  media: { kind: "image", mime: "image/png", durationSeconds: null },
  frames: [{ mime: "image/png", base64: "cGhvdG8", atSeconds: null }],
};

describe("FakeGateway.analyzeExerciseMedia", () => {
  it("names the exercise the user typed, and answers the real schema", async () => {
    const result = await new FakeGateway().analyzeExerciseMedia({
      ...mediaInput,
      title: "Air Squat Variation 01",
    });

    const data = dataOf(result);
    expect(exerciseMediaAnalysisSchema.safeParse(data).success).toBe(true);
    expect(data.exercises).toHaveLength(1);
    expect(data.exercises[0]).toMatchObject({
      proposedName: "Air Squat Variation 01",
      confidence: 0.9,
      primaryMusclesRaw: ["quadriceps"],
      equipmentRaw: ["bodyweight"],
    });
    expect(data.exercises[0]?.segment).toEqual({ startSeconds: 0, endSeconds: 18 });
    expect(result.runId).toMatch(/^fake-media-/);
    expect(result.resolvedModel).toBeNull();
  });

  it("gives a photo no segment, because it has no timeline", async () => {
    const data = dataOf(
      await new FakeGateway().analyzeExerciseMedia({
        ...photoInput,
        title: "Sissy Squat",
      }),
    );

    expect(data.exercises[0]?.segment).toBeNull();
  });

  it("falls back to the squat fixture when the user typed no title", async () => {
    const data = dataOf(await new FakeGateway().analyzeExerciseMedia(mediaInput));

    expect(exerciseMediaAnalysisSchema.safeParse(data).success).toBe(true);
    expect(data.exercises[0]?.proposedName).toBe("Barbell Back Squat");
    expect(data.exercises[0]?.confidence).toBeGreaterThan(0);
    expect(data.exercises[0]?.confidence).toBeLessThanOrEqual(1);
  });

  it("is deterministic for the same media", async () => {
    const gateway = new FakeGateway();
    const first = await gateway.analyzeExerciseMedia(mediaInput);

    expect(await gateway.analyzeExerciseMedia(mediaInput)).toEqual(first);
  });

  it("records the attempt as a media_analysis run when a writer is bound", async () => {
    const runs = recorder();
    const result = await new FakeGateway({ runs }).analyzeExerciseMedia(mediaInput);

    expect(runs.started).toEqual([
      {
        userId: "user-1",
        task: "media_analysis",
        requestedModel: "video",
        schemaVersion: 1,
      },
    ]);
    expect(runs.finished[0]).toMatchObject({
      runId: result.runId,
      status: "succeeded",
    });
  });

  it("reports an empty analysis as a success that saw nothing", async () => {
    const runs = recorder();
    const data = dataOf(
      await new FakeGateway({ runs, failWith: "empty_analysis" }).analyzeExerciseMedia({
        ...mediaInput,
        title: "Air Squat Variation 01",
      }),
    );

    expect(data.exercises).toEqual([]);
    expect(exerciseMediaAnalysisSchema.safeParse(data).success).toBe(true);
    // A valid answer, so the run succeeded; the service decides what an empty
    // analysis means for the entry.
    expect(runs.finished[0]?.status).toBe("succeeded");
  });

  it("fails the way it was told to, and records that too", async () => {
    const expected = [
      ["zod", "failed_validation"],
      ["timeout", "timeout"],
      ["error", "failed_error"],
    ] as const;

    for (const [fault, outcome] of expected) {
      const runs = recorder();
      const result = await new FakeGateway({
        runs,
        failWith: fault,
      }).analyzeExerciseMedia(mediaInput);

      expect(result.outcome, fault).toBe(outcome);
      expect(result.data).toBeNull();
      expect(runs.finished[0]?.status).toBe(outcome);
      expect(runs.finished[0]?.validationErrorCount).toBe(fault === "zod" ? 1 : 0);
    }
  });
});

describe("FakeGateway.coachReply", () => {
  it("answers deterministically, saying what the log holds without introducing itself", async () => {
    const gateway = new FakeGateway();
    const first = dataOf(await gateway.coachReply(coachReplyInput()));
    const second = dataOf(await gateway.coachReply(coachReplyInput()));

    expect(first).toEqual(second);
    expect(first.reply).not.toContain("an AI coach");
    expect(first.reply).toContain("2 completed workouts");
    expect(first.proposal).toBeNull();
  });

  it("says there is nothing yet when the history is empty", async () => {
    const reply = dataOf(
      await new FakeGateway().coachReply(
        coachReplyInput({ context: { ...coachReplyInput().context, history: [] } }),
      ),
    );

    expect(reply.reply).toContain("no completed workouts recorded yet");
  });

  it("proposes a rest day only when the server offered one", async () => {
    const gateway = new FakeGateway();

    const offered = dataOf(
      await gateway.coachReply(coachReplyInput({ message: "Can I rest today?" })),
    );
    expect(offered.proposal).toEqual({ kind: "rest_today" });
    expect(offered.proposalReason).not.toBeNull();

    const closed = dataOf(
      await gateway.coachReply(
        coachReplyInput({
          message: "Can I rest today?",
          offers: [
            { kind: "rest_today", available: false, reason: "No rest day left." },
          ],
        }),
      ),
    );
    expect(closed.proposal).toBeNull();
    expect(closed.unsupportedRequest).toBe("No rest day left.");

    const never = dataOf(
      await gateway.coachReply(
        coachReplyInput({ message: "Can I rest today?", offers: [] }),
      ),
    );
    expect(never.proposal).toBeNull();
  });

  it("proposes a swap only for two dates the offer listed", async () => {
    const gateway = new FakeGateway();

    const named = dataOf(
      await gateway.coachReply(
        coachReplyInput({ message: "Swap 2026-09-07 and 2026-09-08 please" }),
      ),
    );
    expect(named.proposal).toEqual({
      kind: "swap_days",
      firstDate: "2026-09-07",
      secondDate: "2026-09-08",
    });

    // A weekday names two dates in a fortnight, so the fake asks instead of
    // choosing one — the behaviour the prompt requires of a real model.
    const vague = dataOf(
      await gateway.coachReply(coachReplyInput({ message: "Swap Monday for Friday" })),
    );
    expect(vague.proposal).toBeNull();
    expect(vague.unsupportedRequest).toMatch(/two exact dates/);

    const closed = dataOf(
      await gateway.coachReply(
        coachReplyInput({
          message: "Swap 2026-09-07 and 2026-09-08 please",
          offers: [
            {
              kind: "swap_days",
              available: false,
              reason: "There are not two days left in this plan.",
              eligibleDates: [],
              trainedDates: ["2026-09-07"],
            },
          ],
        }),
      ),
    );
    expect(closed.proposal).toBeNull();
    expect(closed.unsupportedRequest).toBe("There are not two days left in this plan.");

    const never = dataOf(
      await gateway.coachReply(
        coachReplyInput({ message: "Swap 2026-09-07 and 2026-09-08", offers: [] }),
      ),
    );
    expect(never.proposal).toBeNull();
  });

  it("brings the most recent skipped workout to today only when the offer lists one", async () => {
    const gateway = new FakeGateway();
    const ask = async (offers: CoachActionOffer[], message: string) =>
      dataOf(await gateway.coachReply(coachReplyInput({ message, offers })));
    const offer = (
      overrides: Partial<Extract<CoachActionOffer, { kind: "catch_up_day" }>> = {},
    ): CoachActionOffer => ({
      kind: "catch_up_day",
      available: true,
      reason: null,
      missed: [
        { date: "2026-09-06", name: "Pull" },
        { date: "2026-09-05", name: "Push" },
      ],
      ...overrides,
    });

    const listed = await ask([offer()], "I skipped yesterday, can I do it today?");
    expect(listed.proposal).toEqual({ kind: "catch_up_day", missedDate: "2026-09-06" });

    const closed = await ask(
      [offer({ available: false, reason: "A workout is open.", missed: [] })],
      "I missed yesterday",
    );
    expect(closed.proposal).toBeNull();
    expect(closed.unsupportedRequest).toBe("A workout is open.");

    const never = await ask([], "I skipped yesterday, can I do it today?");
    expect(never.proposal).toBeNull();
  });

  it("starts a proposed reset on the first day the offer listed, and on none when it listed none", async () => {
    const gateway = new FakeGateway();
    const ask = async (startDates?: string[]) =>
      dataOf(
        await gateway.coachReply(
          coachReplyInput({
            message: "Please reset my plan",
            offers: [
              {
                kind: "reset_plan",
                available: true,
                reason: null,
                ...(startDates === undefined ? {} : { startDates }),
              },
            ],
          }),
        ),
      );

    expect((await ask(["2026-09-08", "2026-09-09"])).proposal).toEqual({
      kind: "reset_plan",
      startsOn: "2026-09-08",
    });
    expect((await ask([])).proposal).toEqual({ kind: "reset_plan" });
    expect((await ask()).proposal).toEqual({ kind: "reset_plan" });
  });

  it("picks an offered target option by id and refuses one that was not offered", async () => {
    const gateway = new FakeGateway();

    const picked = dataOf(
      await gateway.coachReply(
        coachReplyInput({ message: `Please apply option ${COACH_OPTION_ID}` }),
      ),
    );
    expect(picked.proposal).toEqual({
      kind: "apply_target_option",
      optionId: COACH_OPTION_ID,
    });

    const refused = dataOf(
      await gateway.coachReply(
        coachReplyInput({ message: "Please apply option opt-nope" }),
      ),
    );
    expect(refused.proposal).toBeNull();
    expect(refused.unsupportedRequest).toMatch(/not one the app offered/);
  });

  it("names a frequency change as unsupported instead of pretending", async () => {
    const reply = dataOf(
      await new FakeGateway().coachReply(
        coachReplyInput({ message: "Make it four days a week" }),
      ),
    );

    expect(reply.proposal).toBeNull();
    expect(reply.unsupportedRequest).toMatch(/frequency/);
  });

  it("can forge a proposal nobody offered, for the service's check", async () => {
    const reply = dataOf(
      await new FakeGateway({ failWith: "forged_action" }).coachReply(
        coachReplyInput(),
      ),
    );

    expect(reply.proposal?.kind).toBe("apply_target_option");
    const offeredIds = coachOffers.flatMap((offer) =>
      offer.kind === "target_option" ? [offer.optionId] : [],
    );
    expect(
      reply.proposal?.kind === "apply_target_option" &&
        offeredIds.includes(reply.proposal.optionId),
    ).toBe(false);
  });

  it("reports the shared faults as themselves and records the run", async () => {
    for (const [fault, outcome] of [
      ["zod", "failed_validation"],
      ["timeout", "timeout"],
      ["error", "failed_error"],
    ] as const) {
      const runs = recorder();
      const result = await new FakeGateway({ runs, failWith: fault }).coachReply(
        coachReplyInput(),
      );

      expect(result.outcome).toBe(outcome);
      expect(result.data).toBeNull();
      expect(runs.started[0]).toMatchObject({
        task: "coach_conversation",
        requestedModel: "fast",
      });
      expect(runs.finished[0]?.status).toBe(outcome);
    }
  });

  it("does not answer a turn that was already cancelled", async () => {
    const controller = new AbortController();
    controller.abort();

    const result = await new FakeGateway().coachReply(coachReplyInput(), {
      signal: controller.signal,
    });

    expect(result.outcome).toBe("failed_error");
    expect(result.data).toBeNull();
  });
});
