import { describe, expect, it } from "vitest";

import type { PlannerProfile } from "@/domain/planning/contract";
import {
  firstWeekWorkoutOffsets,
  UnsupportedScheduleError,
} from "@/domain/planning/workout-schedule";
import { weekdayForOffset } from "@/domain/planning/validate-first-cycle";

const PROFILE: PlannerProfile = {
  goal: "Strength",
  experience: "beginner",
  availableDays: [0, 1, 2, 3, 4, 5, 6],
  maxWorkoutMinutes: 60,
  effortScale: "rir",
  noveltyPreference: "balanced",
  unitSystem: "metric",
  restrictions: [],
};

describe("firstWeekWorkoutOffsets", () => {
  it("honours every supported count, weekday subset and cycle start weekday", () => {
    for (let mask = 0; mask < 128; mask += 1) {
      const availableDays = PROFILE.availableDays.filter((day) => mask & (1 << day));
      for (
        let workoutsPerWeek = 2;
        workoutsPerWeek <= availableDays.length;
        workoutsPerWeek += 1
      ) {
        for (let startDay = 1; startDay <= 7; startDay += 1) {
          const startsOn = `2026-09-0${String(startDay)}`;
          const profile = { ...PROFILE, availableDays, workoutsPerWeek };
          const offsets = firstWeekWorkoutOffsets(profile, startsOn);
          expect(offsets).toHaveLength(workoutsPerWeek);
          expect(new Set(offsets).size).toBe(workoutsPerWeek);
          expect(
            offsets.every((offset) =>
              availableDays.includes(weekdayForOffset(startsOn, offset)),
            ),
          ).toBe(true);
          expect(
            firstWeekWorkoutOffsets(
              {
                ...profile,
                availableDays: [...availableDays].reverse().concat(availableDays),
              },
              startsOn,
            ),
          ).toEqual(offsets);
        }
      }
    }
  });

  it("spreads workouts across the repeating week with deterministic ties", () => {
    expect(
      firstWeekWorkoutOffsets({ ...PROFILE, workoutsPerWeek: 3 }, "2026-09-07"),
    ).toEqual([0, 2, 4]);
    expect(
      firstWeekWorkoutOffsets({ ...PROFILE, workoutsPerWeek: 2 }, "2026-09-07"),
    ).toEqual([0, 3]);
  });

  it.each([null, undefined])(
    "keeps every distinct available weekday for legacy frequency %s",
    (workoutsPerWeek) => {
      expect(
        firstWeekWorkoutOffsets(
          { ...PROFILE, availableDays: [5, 1, 1, 3], workoutsPerWeek },
          "2026-09-07",
        ),
      ).toEqual([0, 2, 4]);
    },
  );

  it.each([1, 8, 2.5, NaN])("rejects invalid explicit count %s", (workoutsPerWeek) => {
    expect(() =>
      firstWeekWorkoutOffsets({ ...PROFILE, workoutsPerWeek }, "2026-09-07"),
    ).toThrow(UnsupportedScheduleError);
  });

  it("does not count duplicate available days toward frequency", () => {
    expect(() =>
      firstWeekWorkoutOffsets(
        { ...PROFILE, availableDays: [1, 1, 3], workoutsPerWeek: 3 },
        "2026-09-07",
      ),
    ).toThrow("cannot exceed");
  });
});
