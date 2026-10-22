import { describe, expect, it } from "vitest";

import type {
  PlanCandidate,
  PlanGenerationInput,
  PlannerProfile,
} from "@/domain/planning/contract";
import { buildFirstCycleMessages } from "@/server/ai/prompts/first-cycle-v1";
import {
  COMPACT_JSON_NOTE,
  MAX_GROUP_LABEL_LENGTH,
  minuteBudgetLine,
} from "@/server/ai/prompts/plan-rules";
import { planWeekJsonSchema } from "@/server/ai/schemas/plan-draft";

/**
 * The parts of the shared rule set (`plan-rules.ts`) that a saved live probe
 * caught wrong and that no gate would ever catch again, because they are about
 * what the model is told rather than what a draft is checked against:
 *
 * - a candidate table whose header names fewer columns than a row carries,
 *   which is why a model priced a Wednesday at 68 minutes of a 60-minute
 *   budget without knowing which exercise on it was unilateral;
 * - length ceilings the schema enforces silently, which is why a model's
 *   8-character superset label repeatedly came back 13 to 31 characters long.
 *
 * Both are read straight off the JSON schema the model is actually handed
 * (`planWeekJsonSchema`), not off the prompt's own imported constants, so a
 * schema column widened without a matching prompt edit fails here rather than
 * drifting quietly a second time.
 */

const STARTS_ON = "2026-09-05";

function profile(): PlannerProfile {
  return {
    goal: "Get stronger",
    experience: "beginner",
    availableDays: [1, 3],
    maxWorkoutMinutes: 45,
    effortScale: "rir",
    noveltyPreference: "balanced",
    unitSystem: "metric",
    restrictions: [],
    heightCm: null,
    bodyweightHistory: [],
  };
}

function candidate(
  index: number,
  overrides: Partial<PlanCandidate> = {},
): PlanCandidate {
  const id = index.toString(16).padStart(8, "0");
  return {
    exerciseId: `${id}-1111-4111-8111-111111111111`,
    name: `Exercise ${String(index)}`,
    modality: index % 3 === 0 ? "isometric" : "strength",
    laterality: index % 4 === 0 ? "unilateral" : "bilateral",
    difficulty: index % 5 === 0 ? null : "intermediate",
    patternSlug: "squat",
    equipmentSlug: "barbell",
    ...overrides,
  };
}

function messagesFor(candidates: PlanCandidate[]): { system: string; user: string } {
  const input: PlanGenerationInput = {
    userId: "user-1",
    cycleReviewId: null,
    startsOn: STARTS_ON,
    profile: profile(),
    candidates,
    allowedActions: [],
  };
  const [system, user] = buildFirstCycleMessages(input);
  const text = (content: string | unknown[] | undefined): string =>
    typeof content === "string" ? content : "";

  return { system: text(system?.content), user: text(user?.content) };
}

/** Depth-first search for the one `maxLength` under a JSON schema subtree. */
function maxLengthIn(node: unknown): number {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = maxLengthIn(child);
      if (found !== -1) return found;
    }
    return -1;
  }
  if (typeof node !== "object" || node === null) return -1;

  const record = node as Record<string, unknown>;
  if (typeof record["maxLength"] === "number") return record["maxLength"];

  for (const value of Object.values(record)) {
    const found = maxLengthIn(value);
    if (found !== -1) return found;
  }
  return -1;
}

/** The node at a `/`-separated path of `properties`/`items` steps. */
function nodeAt(schema: Record<string, unknown>, path: string[]): unknown {
  let node: unknown = schema;
  for (const step of path) {
    if (typeof node !== "object" || node === null) return undefined;
    node = (node as Record<string, unknown>)[step];
  }
  return node;
}

describe("the candidate table", () => {
  it("names every column a row actually carries, in order", () => {
    const { user } = messagesFor([candidate(1), candidate(4)]);
    const lines = user.split("\n");

    const header = lines.find((line) => line.startsWith("Every exercise you may name"));
    if (header === undefined) throw new Error("candidate header not found");
    const columns = header
      .slice(header.indexOf("Columns:") + "Columns:".length)
      .split("|");

    const row = lines.find(
      (line) => line.startsWith("- ") && line.includes("Exercise 1"),
    );
    if (row === undefined) throw new Error("candidate row not found");
    const fields = row.split("|");

    expect(columns).toHaveLength(fields.length);
    // Column 5 (1-indexed) is where laterality sits on the row; the header must
    // name it there too, not read as "difficulty" one column early.
    expect(columns[4]?.trim()).toBe("laterality");
  });
});

describe("the output length limits", () => {
  it("states every ceiling the schema enforces, read from the schema itself", () => {
    const { system } = messagesFor([candidate(1)]);
    const rule = system.split("\n").find((line) => line.startsWith("13. "));
    if (rule === undefined) throw new Error("the length-limit rule was not found");

    const cycleTitle = nodeAt(planWeekJsonSchema, ["properties", "cycleTitle"]);
    const summary = nodeAt(planWeekJsonSchema, ["properties", "summary"]);
    const warnings = nodeAt(planWeekJsonSchema, ["properties", "warnings"]) as
      Record<string, unknown> | undefined;
    const dayName = nodeAt(planWeekJsonSchema, [
      "properties",
      "days",
      "items",
      "properties",
      "name",
    ]);
    const explanation = nodeAt(planWeekJsonSchema, [
      "properties",
      "days",
      "items",
      "properties",
      "exercises",
      "items",
      "properties",
      "explanation",
    ]);
    const groupLabel = nodeAt(planWeekJsonSchema, [
      "properties",
      "days",
      "items",
      "properties",
      "groups",
      "items",
      "properties",
      "label",
    ]);

    expect((cycleTitle as Record<string, unknown> | undefined)?.["maxLength"]).toBe(80);
    expect((summary as Record<string, unknown> | undefined)?.["maxLength"]).toBe(1000);
    expect(warnings?.["maxItems"]).toBe(20);
    expect(maxLengthIn(warnings?.["items"])).toBe(200);
    expect((dayName as Record<string, unknown> | undefined)?.["maxLength"]).toBe(80);
    expect((explanation as Record<string, unknown> | undefined)?.["maxLength"]).toBe(
      500,
    );
    expect(maxLengthIn(groupLabel)).toBe(MAX_GROUP_LABEL_LENGTH);

    for (const limit of [
      (cycleTitle as Record<string, unknown>)["maxLength"],
      (summary as Record<string, unknown>)["maxLength"],
      warnings?.["maxItems"],
      maxLengthIn(warnings?.["items"]),
      (dayName as Record<string, unknown>)["maxLength"],
      (explanation as Record<string, unknown>)["maxLength"],
      maxLengthIn(groupLabel),
    ]) {
      expect(rule).toContain(String(limit));
    }
  });
});

describe("the minute-budget rule", () => {
  it("says a unilateral exercise doubles both its work and its rest", () => {
    const { system } = messagesFor([candidate(1)]);

    expect(system).toContain(
      "For a unilateral exercise, both the work and the rest are counted twice, once for each side",
    );
    expect(system).toContain(
      "a bilateral or unspecified-laterality exercise counts once",
    );
  });
});

describe("the minute budget", () => {
  it("asks for a day between 80% and 90% of the budget and states the band in minutes", () => {
    const { system, user } = messagesFor([candidate(1)]);

    expect(system).toContain("9. Plan every training day to between 80% and 90%");
    expect(user).toContain(
      "Minute budget for a training day: 45. Plan each training day to 36 to 40 minutes.",
    );
    expect(minuteBudgetLine({ maxWorkoutMinutes: 90 })).toContain("72 to 81 minutes");
  });

  it("measures a day the way a gym session runs: setup, written warm-ups and a default rest", () => {
    const { system } = messagesFor([candidate(1)]);
    const rule = system.split("\n").find((line) => line.startsWith("9. ")) ?? "";

    expect(rule).toContain("90 seconds of setup");
    expect(rule).toContain("restSeconds is null");
    expect(rule).toContain("role warmup counts like any other set");
    // The workout shows no warm-up the plan did not write, so none is priced.
    expect(rule).not.toContain("push, pull, hinge and knee");
    expect(rule).not.toContain("2 warm-up sets");
    expect(rule).not.toContain("no extra setup allowance is invented");
    expect(rule).not.toContain("Final rest also covers transition");
  });

  it("gives every training day the session less cardio, a leg day included", () => {
    const line = minuteBudgetLine({ maxWorkoutMinutes: 90, includeCardio: true });

    expect(line).toBe(
      "Minute budget for a training day: 90. The app adds 30 minutes of cardio after the last exercise of every training day (low-impact on a dedicated leg day), which the estimate counts as 31.5 minutes with its setup, so plan every training day to 41 to 49 minutes. Plan no cardio yourself.",
    );
    expect(line).not.toContain("72 to 81");
    expect(line).not.toContain("48 to 54");
  });

  it("states one budget when the session is too short to hold the cardio", () => {
    expect(minuteBudgetLine({ maxWorkoutMinutes: 60, includeCardio: true })).toBe(
      "Minute budget for a training day: 60. Plan each training day to 48 to 54 minutes.",
    );
  });
});

describe("the trainer's day", () => {
  it("spells out the pull day and the leg day the way it does the chest day", () => {
    const { system } = messagesFor([candidate(1)]);

    expect(system).toContain(
      "A pull day runs a vertical pull, a row, then a rack pull or deadlift, a second row or pullover, then a biceps superset.",
    );
    expect(system).toContain(
      "A leg day runs a sumo or conventional deadlift, a squat, a Romanian deadlift, then a single-leg superset such as a split squat with a lunge.",
    );
  });

  it("asks for the exact lift, never two of the same on a day", () => {
    const { system } = messagesFor([candidate(1)]);

    expect(system).toContain(
      "squats, deadlifts, sumo deadlifts, Romanian deadlifts and rack pulls are different lifts",
    );
    expect(system).toContain("never two of the same lift on one day");
    expect(system).toContain(
      "Finish every day except a dedicated leg day with a core circuit",
    );
  });
});

describe("the first-cycle rule list", () => {
  it("numbers its rules 1 to 16 once each and asks for a compact answer", () => {
    const { system } = messagesFor([candidate(1)]);
    const numbers = system
      .split("\n")
      .flatMap((line) => /^(\d+)\. /.exec(line)?.[1] ?? [])
      .map(Number);

    expect(numbers).toEqual(Array.from({ length: 16 }, (_, index) => index + 1));
    expect(system).toContain(COMPACT_JSON_NOTE);
  });
});

describe("prompt size", () => {
  it("fits a full candidate pool with headroom", () => {
    const candidates = Array.from({ length: 330 }, (_, index) => candidate(index));
    const { system, user } = messagesFor(candidates);

    // Measured on this fixture at write time: system+user well under 65,000
    // characters. The margin is headroom against ordinary rule growth, not
    // license for the prompt to grow silently — a jump past this budget should
    // be a deliberate, reviewed change.
    expect(system.length + user.length).toBeLessThanOrEqual(65_000);
  });
});
