import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

import { FEEL_DROP_WHY, FEEL_HOLD_WHY } from "@/domain/progression/effort";
import { PAIN_HOLD_WHY } from "@/domain/progression/from-cyclefit";
import {
  LEGACY_WHY_TEMPLATES,
  currentWhyTemplate,
} from "@/domain/progression/legacy-why";
import {
  NEEDS_REFERENCE_WHY,
  NON_EVALUABLE_WHY,
  VOLUME_ADD_SET_WHY,
  BODYWEIGHT_ADD_SET_WHY,
  WAVE_LIGHT_WHY,
  WAVE_REPEAT_WHY,
  nextPrescription,
  waveWeekShown,
  type ExerciseConfig,
  type LoggedEntry,
} from "@/domain/progression/next-prescription";
import { MANUAL_SET_SEQUENCE_REASON } from "@/domain/workouts/planned-set-prescription";

const slots = (template: string): string[] =>
  [...template.matchAll(/\{\d+\}/g)].map((match) => match[0]).sort();

const source = (path: string): string =>
  readFileSync(resolve(process.cwd(), path), "utf8");

describe("the old-to-current why table", () => {
  const pairs = [...LEGACY_WHY_TEMPLATES];

  it("maps an older wording to one that has no em dash", () => {
    expect(pairs.length).toBeGreaterThan(0);
    for (const [legacy, current] of pairs) {
      expect(legacy).not.toBe(current);
      expect(current).not.toContain("—");
    }
  });

  it("keeps every argument slot, so the stored arguments still fit", () => {
    for (const [legacy, current] of pairs) {
      expect(slots(current), legacy).toEqual(slots(legacy));
    }
  });

  it("never maps a current wording to something else", () => {
    for (const [, current] of pairs) {
      expect(LEGACY_WHY_TEMPLATES.has(current), current).toBe(false);
    }
  });

  it("maps the reasons other code recognises by their text to their current constants", () => {
    const mapped = (legacy: string) => LEGACY_WHY_TEMPLATES.get(legacy);
    expect(mapped("Hard two workouts running — down {0} {1}.")).toBe(FEEL_DROP_WHY);
    expect(mapped("Your last set felt hard — same weight until it feels right.")).toBe(
      FEEL_HOLD_WHY,
    );
    expect(
      mapped(
        "Captured targets cannot be graded together — no progression or stall inferred.",
      ),
    ).toBe(NON_EVALUABLE_WHY);
    expect(
      mapped(
        "Captured targets cannot be graded together, so no progression or stall is inferred.",
      ),
    ).toBe(NON_EVALUABLE_WHY);
    expect(mapped("Every set clean — same weight, {0} sets this time.")).toBe(
      VOLUME_ADD_SET_WHY,
    );
    expect(mapped("{0} reps in every set — add a set and go back to {1}.")).toBe(
      BODYWEIGHT_ADD_SET_WHY,
    );
    expect(
      mapped("Week {0} came up short — run it again: {1} {2} for {3}+ reps."),
    ).toBe(WAVE_REPEAT_WHY);
    expect(
      mapped(
        "Week {0} is the light week — {1} {2} for {3} reps, then the wave starts again.",
      ),
    ).toBe(WAVE_LIGHT_WHY);
    expect(
      mapped(
        "No maximum recorded for this exercise yet — log a hard set or set a training max, and the percentages follow.",
      ),
    ).toBe(NEEDS_REFERENCE_WHY[0]);
    expect(
      mapped(
        "Pain was flagged last time — same target, nothing added until it is clear.",
      ),
    ).toBe(PAIN_HOLD_WHY);
    expect(
      mapped(
        "Individual warm-up or varying set targets use manual progression so one repeated target cannot replace the sequence.",
      ),
    ).toBe(MANUAL_SET_SEQUENCE_REASON);
  });

  it("is held to what the engine says: every current wording is in its source", () => {
    const owners = [
      source("src/domain/progression/next-prescription.ts"),
      source("src/domain/progression/effort.ts"),
      source("src/domain/progression/from-cyclefit.ts"),
      source("src/domain/workouts/planned-set-prescription.ts"),
    ].join("\n");
    // These two openings are filled in by the engine from a label, so they are
    // checked against what it returns, below.
    const labelled = /^(Bodyweight|Fixed load): /;
    for (const [, current] of pairs) {
      if (labelled.test(current)) continue;
      expect(owners, current).toContain(JSON.stringify(current).slice(1, -1));
    }
  });

  it("covers the labelled bodyweight reasons as the engine words them", () => {
    const bodyweight: ExerciseConfig = { sets: 3, reps: 10, policy: "linear" };
    const rows = (reps: number[]): LoggedEntry[] => [
      {
        date: "2026-01-01",
        target: { sets: 3, reps: 10 },
        sets: reps.map((count) => ({ weight: 0, reps: count, done: true })),
      },
    ];
    const said = [
      nextPrescription({ entries: rows([10, 10, 8]), config: bodyweight, unit: "kg" }),
      nextPrescription({ entries: rows([10, 10, 10]), config: bodyweight, unit: "kg" }),
      nextPrescription({
        entries: rows([10, 10, 8]),
        config: { ...bodyweight, repsOnly: true },
        unit: "kg",
      }),
      nextPrescription({
        entries: rows([10, 10, 10]),
        config: { ...bodyweight, repsOnly: true },
        unit: "kg",
      }),
    ].map((prescription) => prescription.why?.[0]);

    const current = new Set(LEGACY_WHY_TEMPLATES.values());
    for (const template of said) {
      expect(template).toBeDefined();
      expect(current.has(template!), template).toBe(true);
    }
  });
});

describe("currentWhyTemplate", () => {
  it("reads an old template as the current one and anything else as itself", () => {
    expect(currentWhyTemplate("Stalled {0} sessions — deload to {1} {2}.")).toBe(
      "Stalled {0} workouts. Deload to {1} {2}.",
    );
    expect(currentWhyTemplate("Stalled {0} sessions. Deload to {1} {2}.")).toBe(
      "Stalled {0} workouts. Deload to {1} {2}.",
    );
    expect(currentWhyTemplate("Stalled {0} workouts. Deload to {1} {2}.")).toBe(
      "Stalled {0} workouts. Deload to {1} {2}.",
    );
    expect(currentWhyTemplate("Your own target")).toBe("Your own target");
  });

  it("keeps the starting-weight source slot an old template was stored with", () => {
    expect(currentWhyTemplate("Every rep last time — {0} {1} more. {2}.")).toBe(
      "Every rep last time. {0} {1} more. {2}.",
    );
    expect(currentWhyTemplate("Something else — entirely. {2}.")).toBe(
      "Something else — entirely. {2}.",
    );
  });
});

describe("a wave week frozen with the em-dash wording", () => {
  it("is still found by its template when the policy says nothing", () => {
    expect(
      waveWeekShown({
        policy: null,
        why: [
          "Week {0} came up short — run it again: {1} {2} for {3}+ reps.",
          2,
          90,
          "kg",
          5,
        ],
      }),
    ).toBe(2);
    expect(
      waveWeekShown({
        policy: null,
        why: [
          "Week {0} is the light week — {1} {2} for {3} reps, then the wave starts again.",
          4,
          60,
          "kg",
          5,
        ],
      }),
    ).toBe(4);
  });

  it("is still found by the current template too", () => {
    expect(
      waveWeekShown({ policy: null, why: [WAVE_REPEAT_WHY, 3, 90, "kg", 5] }),
    ).toBe(3);
  });
});
