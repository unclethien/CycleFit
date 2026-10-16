import { describe, expect, it } from "vitest";

import type { PlanCandidate, PlannerProfile } from "@/domain/planning/contract";
import { previewExtend, type ExtendContext } from "@/domain/planning/extend-cycle";
import { weekdayForOffset } from "@/domain/planning/validate-first-cycle";
import { planWeeks } from "@/lib/cycles/cycle-length";
import {
  cyclePlanSchema,
  STORED_CYCLE_MAX_DAYS,
  type CyclePlan,
} from "@/lib/cycles/plan-input";

/**
 * The copy a week later, and what refuses it.
 *
 * Plans are built straight as the stored schema reads them, so every case states
 * the weekday it starts on and which offsets train.
 */

const BENCH: PlanCandidate = {
  exerciseId: "00000000-0000-4000-8000-000000000001",
  name: "Barbell Bench Press",
  modality: "strength",
  laterality: "bilateral",
  difficulty: "beginner",
  patternSlug: "horizontal-push",
  equipmentSlug: "barbell",
};

const ROW: PlanCandidate = {
  exerciseId: "00000000-0000-4000-8000-000000000004",
  name: "Barbell Row",
  modality: "strength",
  laterality: "bilateral",
  difficulty: "beginner",
  patternSlug: "horizontal-pull",
  equipmentSlug: "barbell",
};

const THURSDAY = "2026-10-15";
const FRIDAY = "2026-10-16";
const MONDAY = "2026-10-19";
const TODAY = "2026-10-15";

let planIds = 0;
const planId = (): string =>
  `00000000-0000-4000-a000-${String(++planIds).padStart(12, "0")}`;

/** Ids for the copies, apart from the plan's own so a reuse cannot hide. */
function mintCopyIds(): () => string {
  let next = 0;
  return () => `00000000-0000-4000-b000-${String(++next).padStart(12, "0")}`;
}

type DayShape = { superset?: boolean; load?: number };

/** A stored plan: `trainingOffsets` train, everything else rests. */
function plan(
  startsOn: string,
  dayCount: number,
  trainingOffsets: readonly number[],
  shapes: Record<number, DayShape> = {},
): CyclePlan {
  return cyclePlanSchema.parse({
    startsOn,
    goal: "Get stronger",
    days: Array.from({ length: dayCount }, (_unused, dayOffset) => {
      const training = trainingOffsets.includes(dayOffset);
      const shape = shapes[dayOffset] ?? {};
      const groupId = planId();
      return {
        dayOffset,
        name: training
          ? `Day ${String(weekdayForOffset(startsOn, dayOffset))}`
          : "Rest",
        isRest: !training,
        estimatedMinutes: training ? 45 : null,
        notes: training ? `Notes ${String(dayOffset)}` : undefined,
        groups:
          training && shape.superset
            ? [
                {
                  id: groupId,
                  kind: "superset",
                  label: "A",
                  rounds: 3,
                  restSecondsAfter: 60,
                },
              ]
            : [],
        exercises: training
          ? [BENCH, ROW].map((candidate) => ({
              id: planId(),
              exerciseId: candidate.exerciseId,
              groupId: shape.superset ? groupId : null,
              sets: 3,
              repMin: 8,
              repMax: 12,
              targetLoadKg: shape.load ?? 60,
              targetLoadSource: shape.load === undefined ? undefined : "user",
              targetRir: 2,
              restSeconds: 90,
              progressionStrategy: "double_progression",
              sourceType: "established",
              note: "Keep the bar close",
            }))
          : [],
      };
    }),
  });
}

function context(
  overrides: Partial<ExtendContext> & { plan: CyclePlan },
): ExtendContext {
  return { today: TODAY, newId: mintCopyIds(), ...overrides };
}

const PROFILE: PlannerProfile = {
  goal: "Build strength",
  experience: "beginner",
  availableDays: [1, 4, 6],
  workoutsPerWeek: 3,
  maxWorkoutMinutes: 60,
  effortScale: "rir",
  noveltyPreference: "balanced",
  unitSystem: "metric",
  restrictions: [],
};

function gates(profile: PlannerProfile = PROFILE): NonNullable<ExtendContext["gates"]> {
  return {
    profile,
    candidatesById: new Map([
      [BENCH.exerciseId, BENCH],
      [ROW.exerciseId, ROW],
    ]),
    userEquipmentSlugs: new Set(["barbell"]),
    restrictedPatternSlugs: new Set(),
    restrictedExerciseIds: new Set(),
  };
}

/** Mon (4), Thu (7) and Sat (9) of a Thursday start's week, plus its lead-in. */
const THURSDAY_ELEVEN_DAYS = [0, 2, 4, 7, 9];

function added(result: ReturnType<typeof previewExtend>) {
  if (!result.ok) throw new Error(`Expected an extension, got ${result.reason}`);
  return result;
}

describe("previewExtend", () => {
  it("copies a fortnight's week onto the days after it, on the weekday it already had", () => {
    const stored = plan(MONDAY, 14, [0, 2, 4, 7, 9, 11]);
    const result = added(previewExtend(context({ plan: stored }), 1));

    expect(result.dayCount).toBe(21);
    expect(result.endsOn).toBe("2026-11-08");
    expect(result.days.map((day) => day.dayOffset)).toEqual([
      14, 15, 16, 17, 18, 19, 20,
    ]);
    for (const day of result.days) {
      const source = stored.days[day.dayOffset - 7]!;
      expect(day.name).toBe(source.name);
      expect(day.isRest).toBe(source.isRest);
      expect(day.notes).toBe(source.notes);
      expect(day.estimatedMinutes).toBe(source.estimatedMinutes);
      expect(day.exercises.map((exercise) => exercise.exerciseId)).toEqual(
        source.exercises.map((exercise) => exercise.exerciseId),
      );
      expect(weekdayForOffset(MONDAY, day.dayOffset)).toBe(
        weekdayForOffset(MONDAY, day.dayOffset - 7),
      );
    }
  });

  it("copies sets, reps, rest, rule and note but leaves each load empty and unowned", () => {
    const stored = plan(MONDAY, 14, [0, 2, 4, 7, 9, 11], { 7: { load: 80 } });
    const result = added(previewExtend(context({ plan: stored }), 1));
    const copied = result.days[0]!.exercises[0]!;
    const source = stored.days[7]!.exercises[0]!;

    expect(source.targetLoadKg).toBe(80);
    expect(copied).toMatchObject({
      sets: 3,
      repMin: 8,
      repMax: 12,
      targetRir: 2,
      restSeconds: 90,
      progressionStrategy: "double_progression",
      sourceType: "established",
      note: "Keep the bar close",
      targetLoadKg: null,
      targetLoadSource: null,
    });
    expect(copied.id).not.toBe(source.id);
  });

  it("lays an 11-day Thursday plan out to 18 days ending on a Sunday, then 25", () => {
    const stored = plan(THURSDAY, 11, THURSDAY_ELEVEN_DAYS);
    expect(weekdayForOffset(THURSDAY, 10)).toBe(0);

    const one = added(previewExtend(context({ plan: stored }), 1));
    expect(one.dayCount).toBe(18);
    expect(one.endsOn).toBe("2026-11-01");
    expect(weekdayForOffset(THURSDAY, 17)).toBe(0);
    // Offset 11 is a Monday and copies the Monday at offset 4, not the lead-in's Thursday.
    expect(one.days[0]?.name).toBe(stored.days[4]?.name);
    expect(one.days.map((day) => day.name)).toEqual(
      stored.days.slice(4, 11).map((day) => day.name),
    );

    const two = added(previewExtend(context({ plan: stored }), 2));
    expect(two.dayCount).toBe(25);
    expect(two.endsOn).toBe("2026-11-08");
    // The second added week copies the first one it has just added.
    expect(two.days.slice(7).map((day) => day.name)).toEqual(
      two.days.slice(0, 7).map((day) => day.name),
    );
  });

  it("takes a 17-day Friday plan to 24 days and refuses 31", () => {
    const stored = plan(FRIDAY, 17, [0, 3, 5, 8, 10, 12, 15]);

    const one = added(previewExtend(context({ plan: stored }), 1));
    expect(one.dayCount).toBe(24);
    expect(one.endsOn).toBe("2026-11-08");
    expect(weekdayForOffset(FRIDAY, 23)).toBe(0);

    expect(previewExtend(context({ plan: stored }), 2)).toEqual({
      ok: false,
      reason: "too_long",
    });
  });

  it("never goes past 28 days", () => {
    expect(STORED_CYCLE_MAX_DAYS).toBe(28);

    const fortnight = plan(MONDAY, 14, [0, 2, 4, 7, 9, 11]);
    expect(added(previewExtend(context({ plan: fortnight }), 2)).dayCount).toBe(28);

    const three = plan(MONDAY, 21, [0, 2, 4, 7, 9, 11, 14, 16, 18]);
    expect(added(previewExtend(context({ plan: three }), 1)).dayCount).toBe(28);
    expect(previewExtend(context({ plan: three }), 2)).toEqual({
      ok: false,
      reason: "too_long",
    });

    const full = plan(MONDAY, 28, [0, 2, 4, 7, 9, 11, 14, 16, 18, 21, 23, 25]);
    expect(previewExtend(context({ plan: full }), 1)).toEqual({
      ok: false,
      reason: "too_long",
    });
  });

  it("refuses a plan that has run out, but not on its last day", () => {
    const stored = plan(MONDAY, 14, [0, 2, 4, 7, 9, 11]);
    expect(previewExtend(context({ plan: stored, today: "2026-11-01" }), 1).ok).toBe(
      true,
    );
    expect(previewExtend(context({ plan: stored, today: "2026-11-02" }), 1)).toEqual({
      ok: false,
      reason: "ended",
    });
  });

  describe("groups", () => {
    const stored = plan(MONDAY, 14, [0, 2, 4, 7, 9, 11], {
      0: { superset: true },
      7: { superset: true },
    });

    it("gives every copied group an id the cycle has not used and re-points its members", () => {
      const result = added(previewExtend(context({ plan: stored }), 2));
      const everyGroupId = [
        ...stored.days.flatMap((day) => day.groups.map((group) => group.id)),
        ...result.days.flatMap((day) => day.groups.map((group) => group.id)),
      ];

      // Offset 14 copies the superset at 7, and offset 21 copies that copy.
      expect(
        result.days.filter((day) => day.groups.length > 0).map((day) => day.dayOffset),
      ).toEqual([14, 21]);
      expect(new Set(everyGroupId).size).toBe(everyGroupId.length);
      for (const day of result.days) {
        const own = new Set(day.groups.map((group) => group.id));
        for (const exercise of day.exercises.filter((row) => row.groupId !== null))
          expect(own.has(exercise.groupId!)).toBe(true);
      }
      expect(result.days[0]?.groups[0]).toMatchObject({
        kind: "superset",
        label: "A",
        rounds: 3,
        restSecondsAfter: 60,
      });
    });

    it("leaves the stored plan exactly as it was", () => {
      const before = structuredClone(stored);
      previewExtend(context({ plan: stored }), 2);
      expect(stored).toEqual(before);
    });

    it("produces a plan the stored schema and the group check still accept", () => {
      const result = added(previewExtend(context({ plan: stored }), 2));
      const longer = cyclePlanSchema.safeParse({
        ...stored,
        days: [...stored.days, ...result.days],
      });
      expect(longer.success).toBe(true);
    });
  });

  it("keeps the lead-in and every existing week where they were", () => {
    const stored = plan(THURSDAY, 11, THURSDAY_ELEVEN_DAYS);
    for (const weeks of [1, 2] as const) {
      const result = added(previewExtend(context({ plan: stored }), weeks));
      const before = planWeeks(11);
      const after = planWeeks(result.dayCount);
      // Whole weeks add whole weeks at the end: the lead-in is the same short
      // week and the weeks before the new ones are the same seven days each.
      expect(after.slice(0, before.length)).toEqual(before);
      expect(after).toHaveLength(before.length + weeks);
    }
  });

  describe("against the user's schedule", () => {
    const stored = plan(THURSDAY, 11, THURSDAY_ELEVEN_DAYS);

    it("accepts a week that still fits", () => {
      expect(previewExtend(context({ plan: stored, gates: gates() }), 2).ok).toBe(true);
    });

    it("refuses when the profile now asks for a different weekly count", () => {
      expect(
        previewExtend(
          context({
            plan: stored,
            gates: gates({
              ...PROFILE,
              availableDays: [1, 3, 4, 6],
              workoutsPerWeek: 4,
            }),
          }),
          1,
        ),
      ).toEqual({ ok: false, reason: "schedule_changed" });
    });

    it("refuses when a copied day lands on a weekday the user no longer offers", () => {
      expect(
        previewExtend(
          context({
            plan: stored,
            gates: gates({ ...PROFILE, availableDays: [1, 4] }),
          }),
          1,
        ),
      ).toEqual({ ok: false, reason: "schedule_changed" });
    });

    it("refuses when the equipment a copied exercise needs is gone", () => {
      const noBarbell = { ...gates(), userEquipmentSlugs: new Set<string>() };
      expect(previewExtend(context({ plan: stored, gates: noBarbell }), 1)).toEqual({
        ok: false,
        reason: "schedule_changed",
      });
    });
  });
});
