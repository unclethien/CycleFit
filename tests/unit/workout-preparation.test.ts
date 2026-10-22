import { describe, expect, it } from "vitest";

import {
  MAX_PREPARATION_TOKEN_LENGTH,
  preparationMatchesPlan,
  readPreparationFacts,
  serializePreparationFacts,
  workoutPreparationFactsSchema,
  type WorkoutPreparationFacts,
} from "@/lib/workouts/workout-preparation";

/**
 * The shared half of the preparation proof: what it may say, how it is
 * serialized and what the device may conclude from it without a key.
 */

const id = (suffix: string) => `018f0000-0000-7000-8000-0000000${suffix}`;

const CYCLE_ID = id("00001");
const DAY_ID = id("00002");
const GROUP_ID = id("00003");

function facts(
  overrides: Partial<WorkoutPreparationFacts> = {},
): WorkoutPreparationFacts {
  return workoutPreparationFactsSchema.parse({
    version: 1,
    userId: id("00000"),
    cycleId: CYCLE_ID,
    workoutDayId: DAY_ID,
    planRevision: 4,
    plannedFor: "2026-09-13",
    selectorVersion: 1,
    protectionPolicyVersion: 1,
    durationEstimatorVersion: 1,
    groups: [{ id: GROUP_ID, kind: "superset", restSecondsAfter: 90, position: 0 }],
    slots: [
      {
        id: id("00010"),
        exerciseId: id("00020"),
        position: 0,
        groupId: GROUP_ID,
        patternBucket: "knee",
      },
      {
        id: id("00011"),
        exerciseId: id("00021"),
        position: 1,
        groupId: null,
        patternBucket: null,
      },
    ],
    ...overrides,
  });
}

/** A signed token's shape, without a key: the body is all this half can read. */
function encode(value: WorkoutPreparationFacts | unknown): string {
  const body = Buffer.from(
    typeof value === "object" && value !== null && "version" in value
      ? serializePreparationFacts(value as WorkoutPreparationFacts)
      : JSON.stringify(value),
    "utf8",
  ).toString("base64url");
  return `${body}.${Buffer.from("not-a-real-signature").toString("base64url")}`;
}

describe("what a proof may state", () => {
  it("carries no mint time, so the same plan state signs to the same bytes", () => {
    expect(Object.keys(workoutPreparationFactsSchema.shape)).not.toContain("issuedAt");
    expect(serializePreparationFacts(facts())).toBe(serializePreparationFacts(facts()));
  });

  it("serializes independently of the order the rows arrived in", () => {
    const forwards = facts();
    const backwards = facts({
      slots: [...facts().slots].reverse(),
      groups: [...facts().groups],
    });
    expect(serializePreparationFacts(backwards)).toBe(
      serializePreparationFacts(forwards),
    );
  });

  it("rejects an unknown schema version", () => {
    expect(
      workoutPreparationFactsSchema.safeParse({ ...facts(), version: 2 }).success,
    ).toBe(false);
  });

  it("rejects an implementation version it cannot dispatch", () => {
    for (const [key, version] of [
      ["selectorVersion", 2],
      ["protectionPolicyVersion", 3],
      ["durationEstimatorVersion", 4],
    ] as const)
      expect(
        workoutPreparationFactsSchema.safeParse({ ...facts(), [key]: version }).success,
        key,
      ).toBe(false);
  });

  it.each([1, 2])("reads a proof issued under protection policy %i", (version) => {
    expect(
      workoutPreparationFactsSchema.safeParse({
        ...facts(),
        protectionPolicyVersion: version,
      }).success,
    ).toBe(true);
  });

  it("states cardio only when told to, leaving an earlier proof's bytes alone", () => {
    const [first, second] = facts().slots;
    const earlier = serializePreparationFacts(facts());
    expect(earlier).not.toContain("cardio");

    const stated = facts({
      protectionPolicyVersion: 2,
      slots: [
        { ...first!, cardio: true },
        { ...second!, cardio: false },
      ],
    });
    const body = JSON.parse(serializePreparationFacts(stated)) as {
      slots: { cardio?: boolean }[];
    };
    expect(body.slots.map((row) => row.cardio)).toEqual([true, false]);
    expect(readPreparationFacts(encode(stated))?.slots[0]?.cardio).toBe(true);
  });

  it.each([1, 2, 3])("reads a proof issued under estimator %i", (version) => {
    expect(
      workoutPreparationFactsSchema.safeParse({
        ...facts(),
        durationEstimatorVersion: version,
      }).success,
    ).toBe(true);
  });

  it("bounds both collections rather than trusting their length", () => {
    const slot = facts().slots[0]!;
    expect(
      workoutPreparationFactsSchema.safeParse({
        ...facts(),
        slots: Array.from({ length: 41 }, (_unused, index) => ({
          ...slot,
          id: id(String(10_000 + index)),
        })),
      }).success,
    ).toBe(false);
  });

  it("refuses a stray field rather than stripping it", () => {
    expect(
      workoutPreparationFactsSchema.safeParse({ ...facts(), issuedAt: 1 }).success,
    ).toBe(false);
  });
});

describe("reading a proof body without a key", () => {
  it("decodes the facts it was built from", () => {
    expect(readPreparationFacts(encode(facts()))).toEqual(facts());
  });

  it.each([
    ["not a token", "no-dot-here"],
    ["an empty body", ".c2ln"],
    ["three parts", `${encode(facts())}.extra`],
    ["a body that is not JSON", `${Buffer.from("{oops").toString("base64url")}.c2ln`],
  ])("returns null for %s", (_label, token) => {
    expect(readPreparationFacts(token)).toBeNull();
  });

  it("returns null for a body that decodes but states something else", () => {
    expect(readPreparationFacts(encode({ hello: "world" }))).toBeNull();
  });

  it("refuses a token longer than the wire allows before doing any work", () => {
    expect(
      readPreparationFacts("a".repeat(MAX_PREPARATION_TOKEN_LENGTH + 1)),
    ).toBeNull();
  });

  it("cannot be trusted for authority — a tampered body still decodes", () => {
    const tampered = readPreparationFacts(
      encode(facts({ slots: [{ ...facts().slots[1]!, patternBucket: "arms" }] })),
    );
    // Which is exactly why the server verifies the signature itself: this half
    // is a preview, never a permission.
    expect(tampered?.slots[0]?.patternBucket).toBe("arms");
  });
});

describe("matching a proof against the plan on the device", () => {
  const GROUP = {
    id: GROUP_ID,
    kind: "superset" as const,
    restSecondsAfter: 90,
    position: 0,
  };
  const plan = {
    cycleId: CYCLE_ID,
    workoutDayId: DAY_ID,
    planRevision: 4,
    date: "2026-09-13",
    groups: [GROUP],
    plannedExercises: [
      { id: id("00010"), exerciseId: id("00020"), position: 0, groupId: GROUP_ID },
      { id: id("00011"), exerciseId: id("00021"), position: 1, groupId: null },
    ],
  };

  it("accepts the plan it was issued for, in any order", () => {
    expect(preparationMatchesPlan(facts(), plan)).toBe(true);
    expect(
      preparationMatchesPlan(facts(), {
        ...plan,
        plannedExercises: [...plan.plannedExercises].reverse(),
      }),
    ).toBe(true);
  });

  it("accepts a cached plan that never recorded its revision", () => {
    const { planRevision: _omitted, ...legacy } = plan;
    expect(preparationMatchesPlan(facts(), legacy)).toBe(true);
  });

  it.each([
    ["another cycle", { cycleId: id("00099") }],
    ["another day", { workoutDayId: id("00099") }],
    ["another revision", { planRevision: 5 }],
    ["another date", { date: "2026-09-14" }],
    [
      "a group that was added",
      {
        groups: [
          GROUP,
          {
            id: id("00098"),
            kind: "circuit" as const,
            restSecondsAfter: null,
            position: 1,
          },
        ],
      },
    ],
    // The server compares groups on all four fields, so the preview has to
    // refuse exactly what the start would be refused for — after the workout.
    [
      "a group remade as a plain row",
      { groups: [{ ...GROUP, kind: "normal" as const }] },
    ],
    [
      "a group whose rest was edited",
      { groups: [{ ...GROUP, restSecondsAfter: 120 }] },
    ],
    ["a group that moved", { groups: [{ ...GROUP, position: 3 }] }],
  ])("refuses %s", (_label, overrides) => {
    expect(preparationMatchesPlan(facts(), { ...plan, ...overrides })).toBe(false);
  });

  it.each([
    ["a slot that moved", { position: 9 }],
    ["a slot that changed exercise", { exerciseId: id("00098") }],
    ["a slot that left its group", { groupId: null }],
    ["a slot that is not in the proof", { id: id("00098") }],
  ])("refuses %s", (_label, overrides) => {
    expect(
      preparationMatchesPlan(facts(), {
        ...plan,
        plannedExercises: [
          { ...plan.plannedExercises[0]!, ...overrides },
          plan.plannedExercises[1]!,
        ],
      }),
    ).toBe(false);
  });

  it("refuses a plan with a slot the proof never described", () => {
    expect(
      preparationMatchesPlan(facts(), {
        ...plan,
        plannedExercises: [
          ...plan.plannedExercises,
          { id: id("00012"), exerciseId: id("00022"), position: 2, groupId: null },
        ],
      }),
    ).toBe(false);
  });
});
