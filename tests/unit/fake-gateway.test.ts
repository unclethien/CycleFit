import { describe, expect, it } from "vitest";

import { validateFirstCycle } from "@/domain/planning/validate-first-cycle";
import { FakeGateway } from "@/server/ai/gateway/fake-gateway";
import { planDraftSchema } from "@/server/ai/schemas/plan-draft";
import type {
  PlanCandidate,
  PlanGenerationInput,
  PlannerProfile,
} from "@/server/ai/gateway/types";

/**
 * The fake is what every test and every `ENABLE_AI=false` dev session plans
 * from, so these pin the three properties the rest of the app leans on:
 * determinism, never inventing an action outside the allowed set, and — for a
 * first cycle — emitting something the safety gates actually accept.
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

describe("FakeGateway.generateWorkoutPlan", () => {
  it("returns a 14-day draft in an AiResult envelope", async () => {
    const gateway = new FakeGateway();
    const result = await gateway.generateWorkoutPlan(input);

    expect(result.data.days).toHaveLength(14);
    expect(result.data.schemaVersion).toBe(1);
    expect(result.runId).toMatch(/^fake-plan-/);
    // No model was resolved because no model was called.
    expect(result.resolvedModel).toBeNull();
    expect(result.repaired).toBe(false);
  });

  it("emits a first cycle the schema and the gates both accept", async () => {
    const gateway = new FakeGateway();
    const result = await gateway.generateWorkoutPlan(input);

    expect(planDraftSchema.safeParse(result.data).success).toBe(true);

    let counter = 0;
    const gated = validateFirstCycle(result.data, {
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
    const result = await gateway.generateWorkoutPlan(input);

    // 2026-09-07 is a Monday, so offsets 0, 2 and 4 are the offered weekdays.
    const training = result.data.days
      .filter((day) => !day.isRest)
      .map((day) => day.dayOffset);

    expect(training).toEqual([0, 2, 4, 7, 9, 11]);
  });

  it("only ever selects actions from the allowed set", async () => {
    const gateway = new FakeGateway();
    const result = await gateway.generateWorkoutPlan(laterCycle);

    const allowedIds = new Set(allowedActions.map((action) => action.id));
    const used = result.data.days
      .flatMap((day) => day.exercises)
      .map((exercise) => exercise.allowedActionId);

    expect(used.length).toBeGreaterThan(0);
    for (const id of used) expect(id !== null && allowedIds.has(id)).toBe(true);
  });

  it("leaves a first cycle's exercises unattached to any action", async () => {
    // Cycle one has no history, so there is no engine-approved move to cite.
    const gateway = new FakeGateway();
    const result = await gateway.generateWorkoutPlan(input);

    const used = result.data.days.flatMap((day) => day.exercises);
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
      const result = await gateway.generateWorkoutPlan(request);

      for (const day of result.data.days) {
        if (day.isRest) expect(day.exercises).toHaveLength(0);
        else expect(day.exercises.length).toBeGreaterThan(0);
      }
    }
  });

  it("falls back to all rest days when the engine allows nothing", async () => {
    const gateway = new FakeGateway();
    const result = await gateway.generateWorkoutPlan({
      ...laterCycle,
      allowedActions: [],
    });

    expect(result.data.days.every((day) => day.isRest)).toBe(true);
  });
});

describe("FakeGateway.createEmbeddings", () => {
  it("returns one vector per input text, with matching metadata", async () => {
    const gateway = new FakeGateway();
    const result = await gateway.createEmbeddings({
      texts: ["barbell squat", "romanian deadlift"],
    });

    expect(result.data.embeddings).toHaveLength(2);
    for (const vector of result.data.embeddings) {
      expect(vector).toHaveLength(result.data.dimensions);
    }
    expect(result.data.model).toBe("fake-embedding-v1");
  });

  it("gives identical text identical vectors, and different text different ones", async () => {
    const gateway = new FakeGateway();
    const result = await gateway.createEmbeddings({
      texts: ["front squat", "front squat", "bench press"],
    });

    const [a, b, c] = result.data.embeddings;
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

    expect(result.data.headline).toBeTruthy();
    expect(result.resolvedModel).toBeNull();
  });

  it("returns a detection for media analysis", async () => {
    const gateway = new FakeGateway();
    const result = await gateway.analyzeExerciseMedia({
      mediaRef: "/app/data/media/clip.mp4",
      mimeType: "video/mp4",
    });

    expect(result.data.detected.length).toBeGreaterThan(0);
    const [first] = result.data.detected;
    expect(first?.confidence).toBeGreaterThan(0);
    expect(first?.confidence).toBeLessThanOrEqual(1);
  });
});
