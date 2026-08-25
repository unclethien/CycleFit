import { describe, expect, it } from "vitest";

import { FakeGateway } from "@/server/ai/gateway/fake-gateway";
import type { PlanGenerationInput } from "@/server/ai/gateway/types";

/**
 * Phase 1 success criterion: "FakeGateway returns fixture PlanDraft in a unit
 * test". These also pin the two properties the rest of the app relies on —
 * determinism, and never inventing an action outside the allowed set.
 */

const allowedActions: PlanGenerationInput["allowedActions"] = [
  {
    id: "action-1",
    exerciseId: "exercise-1",
    kind: "increase_load",
    description: "Add 2.5kg",
  },
  {
    id: "action-2",
    exerciseId: "exercise-2",
    kind: "hold",
    description: "Repeat last week's targets",
  },
];

const input: PlanGenerationInput = {
  userId: "user-1",
  cycleReviewId: null,
  allowedActions,
  context: { availableDays: [1, 3, 5] },
};

describe("FakeGateway.generateWorkoutPlan", () => {
  it("returns a 14-day draft in an AiResult envelope", async () => {
    const gateway = new FakeGateway();
    const result = await gateway.generateWorkoutPlan(input);

    expect(result.data.days).toHaveLength(14);
    expect(result.data.cycleTitle).toBe("Fake first cycle");
    expect(result.runId).toMatch(/^fake-plan-/);
    // No model was resolved because no model was called.
    expect(result.resolvedModel).toBeNull();
    expect(result.repaired).toBe(false);
  });

  it("only ever selects actions from the allowed set", async () => {
    const gateway = new FakeGateway();
    const result = await gateway.generateWorkoutPlan(input);

    const allowedIds = new Set(allowedActions.map((action) => action.id));
    const used = result.data.days
      .flatMap((day) => day.exercises)
      .map((exercise) => exercise.allowedActionId);

    expect(used.length).toBeGreaterThan(0);
    for (const id of used) expect(allowedIds.has(id)).toBe(true);
  });

  it("is deterministic for the same input", async () => {
    const gateway = new FakeGateway();
    const [first, second] = await Promise.all([
      gateway.generateWorkoutPlan(input),
      gateway.generateWorkoutPlan(input),
    ]);

    expect(second).toEqual(first);
  });

  it("produces rest days with no exercises", async () => {
    const gateway = new FakeGateway();
    const result = await gateway.generateWorkoutPlan(input);

    for (const day of result.data.days) {
      if (day.isRestDay) expect(day.exercises).toHaveLength(0);
      else expect(day.exercises.length).toBeGreaterThan(0);
    }
  });

  it("falls back to all rest days when the engine allows nothing", async () => {
    const gateway = new FakeGateway();
    const result = await gateway.generateWorkoutPlan({
      ...input,
      allowedActions: [],
    });

    expect(result.data.days.every((day) => day.isRestDay)).toBe(true);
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
