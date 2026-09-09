import { describe, expect, it } from "vitest";

import {
  EXERCISE_MEDIA_ANALYSIS_SCHEMA_VERSION,
  exerciseMediaAnalysisJsonSchema,
  exerciseMediaAnalysisSchema,
  MAX_ANALYZED_EXERCISES,
  MAX_BENEFIT_LENGTH,
  MAX_BENEFITS,
  MAX_PROPOSED_NAME_LENGTH,
  MAX_RAW_EQUIPMENT,
  MAX_RAW_MUSCLES,
  MEDIA_ANALYSIS_SCHEMA_NAME,
  SUGGESTED_REP_BOUNDS,
} from "@/server/ai/schemas/media-analysis";

/**
 * The first link in the safety chain for an uploaded clip: this schema is the
 * only thing that ever sees what a vision model wrote about someone's media.
 *
 * The cases worth holding it to are the ones a plausible-looking answer would
 * slip past. A 40-label muscle list becomes 40 chips on a review screen. A
 * segment that ends before it starts becomes a video player asking for a
 * negative range. And a property the model may omit is a property the strict
 * response format cannot express, so an `.optional()` anywhere here is a
 * request the provider rejects outright.
 */

function analysis(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: EXERCISE_MEDIA_ANALYSIS_SCHEMA_VERSION,
    exercises: [exercise()],
    notes: "One person doing one movement, filmed from the side.",
    ...overrides,
  };
}

function exercise(overrides: Record<string, unknown> = {}) {
  return {
    proposedName: "Bulgarian Split Squat",
    movementPatternRaw: "lunge",
    primaryMusclesRaw: ["quadriceps", "glutes"],
    secondaryMusclesRaw: ["hamstrings"],
    equipmentRaw: ["dumbbells", "bench"],
    benefits: ["Single-leg strength", "Balance under load"],
    suggestedRepMin: 8,
    suggestedRepMax: 12,
    confidence: 0.82,
    segment: { startSeconds: 1.5, endSeconds: 9 },
    ...overrides,
  };
}

describe("exerciseMediaAnalysisSchema", () => {
  it("accepts a full analysis and keeps every raw label as text", () => {
    const parsed = exerciseMediaAnalysisSchema.parse(analysis());

    expect(parsed.exercises).toHaveLength(1);
    expect(parsed.exercises[0]?.proposedName).toBe("Bulgarian Split Squat");
    expect(parsed.exercises[0]?.primaryMusclesRaw).toEqual(["quadriceps", "glutes"]);
    expect(parsed.exercises[0]?.segment).toEqual({ startSeconds: 1.5, endSeconds: 9 });
  });

  it("accepts an analysis that saw nothing", () => {
    const parsed = exerciseMediaAnalysisSchema.parse(
      analysis({ exercises: [], notes: "" }),
    );

    expect(parsed.exercises).toEqual([]);
  });

  it("accepts null for everything the model could not see", () => {
    const parsed = exerciseMediaAnalysisSchema.parse(
      analysis({
        exercises: [
          exercise({
            movementPatternRaw: null,
            primaryMusclesRaw: [],
            secondaryMusclesRaw: [],
            equipmentRaw: [],
            benefits: [],
            suggestedRepMin: null,
            suggestedRepMax: null,
            segment: null,
          }),
        ],
      }),
    );

    expect(parsed.exercises[0]?.segment).toBeNull();
    expect(parsed.exercises[0]?.suggestedRepMin).toBeNull();
  });

  it("refuses a schema version it does not know", () => {
    expect(
      exerciseMediaAnalysisSchema.safeParse(analysis({ schemaVersion: 2 })).success,
    ).toBe(false);
  });

  it("refuses a field nobody asked for", () => {
    expect(
      exerciseMediaAnalysisSchema.safeParse(analysis({ suggestedLoadKg: 40 })).success,
    ).toBe(false);
    expect(
      exerciseMediaAnalysisSchema.safeParse({
        ...analysis(),
        exercises: [exercise({ formScore: 7 })],
      }).success,
    ).toBe(false);
  });

  it("bounds how much one analysis may carry", () => {
    const tooMany = Array.from({ length: MAX_ANALYZED_EXERCISES + 1 }, () =>
      exercise(),
    );
    expect(
      exerciseMediaAnalysisSchema.safeParse(analysis({ exercises: tooMany })).success,
    ).toBe(false);

    const atLimit = Array.from({ length: MAX_ANALYZED_EXERCISES }, () => exercise());
    expect(
      exerciseMediaAnalysisSchema.safeParse(analysis({ exercises: atLimit })).success,
    ).toBe(true);
  });

  it("bounds every field an exercise entry carries", () => {
    const refused = [
      { proposedName: "" },
      { proposedName: "a".repeat(MAX_PROPOSED_NAME_LENGTH + 1) },
      { primaryMusclesRaw: Array.from({ length: MAX_RAW_MUSCLES + 1 }, () => "quads") },
      {
        secondaryMusclesRaw: Array.from({ length: MAX_RAW_MUSCLES + 1 }, () => "quads"),
      },
      { equipmentRaw: Array.from({ length: MAX_RAW_EQUIPMENT + 1 }, () => "barbell") },
      { benefits: Array.from({ length: MAX_BENEFITS + 1 }, () => "strength") },
      { benefits: ["b".repeat(MAX_BENEFIT_LENGTH + 1)] },
      { primaryMusclesRaw: [""] },
      { suggestedRepMin: SUGGESTED_REP_BOUNDS.min - 1 },
      { suggestedRepMax: SUGGESTED_REP_BOUNDS.max + 1 },
      { suggestedRepMin: 8.5 },
      { confidence: -0.1 },
      { confidence: 1.1 },
      { segment: { startSeconds: -1, endSeconds: 4 } },
      // A boundary that runs backwards: valid numbers, impossible range.
      { segment: { startSeconds: 9, endSeconds: 4 } },
    ];

    for (const override of refused) {
      const result = exerciseMediaAnalysisSchema.safeParse(
        analysis({ exercises: [exercise(override)] }),
      );
      expect(result.success, JSON.stringify(override)).toBe(false);
    }
  });

  it("accepts a segment of zero length, which one frame is", () => {
    expect(
      exerciseMediaAnalysisSchema.safeParse(
        analysis({
          exercises: [exercise({ segment: { startSeconds: 4, endSeconds: 4 } })],
        }),
      ).success,
    ).toBe(true);
  });
});

/** Every object node in an emitted JSON schema, root included. */
function objectNodes(
  node: unknown,
  found: Record<string, unknown>[] = [],
): Record<string, unknown>[] {
  if (Array.isArray(node)) {
    for (const child of node) objectNodes(child, found);
    return found;
  }
  if (typeof node !== "object" || node === null) return found;

  const record = node as Record<string, unknown>;
  if (record["type"] === "object") found.push(record);
  for (const value of Object.values(record)) objectNodes(value, found);

  return found;
}

describe("exerciseMediaAnalysisJsonSchema", () => {
  it("is registered under the name the gateway and the browser stub agree on", () => {
    expect(MEDIA_ANALYSIS_SCHEMA_NAME).toBe("exercise_media_analysis_v1");
  });

  it("is strict-mode compatible at every level", () => {
    const nodes = objectNodes(exerciseMediaAnalysisJsonSchema);

    // The envelope, an exercise and a segment at minimum — a walk that found
    // only the root would pass the assertions below without proving anything.
    expect(nodes.length).toBeGreaterThanOrEqual(3);

    for (const node of nodes) {
      expect(node["additionalProperties"]).toBe(false);

      const properties = Object.keys(
        (node["properties"] ?? {}) as Record<string, unknown>,
      );
      expect(node["required"]).toEqual(properties);
    }
  });

  it("carries no optional property anywhere", () => {
    // `.optional()` is unrepresentable in strict mode; nullability is how the
    // contract says "may be absent". A property missing from `required` would
    // mean an `.optional()` slipped in.
    for (const node of objectNodes(exerciseMediaAnalysisJsonSchema)) {
      const properties = Object.keys(
        (node["properties"] ?? {}) as Record<string, unknown>,
      );
      const required = new Set(node["required"] as string[]);
      for (const name of properties) expect(required.has(name)).toBe(true);
    }
  });
});
