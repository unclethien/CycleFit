import { describe, expect, it } from "vitest";

import {
  classifyDay,
  coreOnUpperSplit,
  groupsOf,
  isSplitWeek,
  missingGroups,
  REQUIRED_GROUPS,
} from "@/domain/planning/muscle-coverage";

import { lookupOf, planCandidate } from "../fixtures/plan-candidate";

/**
 * The rows below are the catalog's own shapes (docs: the exercise workbook),
 * including the ones whose muscle tags are blunt, because those are why the
 * rules are restricted: a chin-up is filed under biceps, a rack pull and a
 * sumo deadlift under back, a rear-delt row under shoulders.
 */

const bench = planCandidate("Barbell Bench Press", "horizontal-push", {
  targetMuscles: ["chest"],
});
const incline = planCandidate("Barbell Incline Bench Press", "horizontal-push", {
  targetMuscles: ["chest"],
});
const fly = planCandidate("Cable Fly", "horizontal-adduction", {
  targetMuscles: ["chest"],
});
const overheadPress = planCandidate("Barbell Overhead Press", "vertical-push", {
  targetMuscles: ["shoulders"],
});
const lateralRaise = planCandidate("Dumbbell Lateral Raise", "shoulder-abduction", {
  targetMuscles: ["shoulders"],
});
const pushdown = planCandidate("Cable Triceps Pushdown", "elbow-extension", {
  targetMuscles: ["triceps"],
});
const closeGripPress = planCandidate(
  "Barbell Close Grip Bench Press",
  "horizontal-push",
  {
    targetMuscles: ["triceps"],
  },
);
const pulldown = planCandidate("Cable Lat Pulldown", "vertical-pull", {
  targetMuscles: ["back"],
});
const chinUp = planCandidate("Chin Up", "vertical-pull", { targetMuscles: ["biceps"] });
const barbellRow = planCandidate("Barbell Row", "horizontal-pull", {
  targetMuscles: ["back"],
});
const rearDeltRow = planCandidate("Dumbbell Rear Delt Row", "horizontal-pull", {
  targetMuscles: ["shoulders"],
});
const shrug = planCandidate("Dumbbell Shrug", "scapular-elevation", {
  targetMuscles: ["trapezius"],
});
const curl = planCandidate("Dumbbell Curl", "elbow-flexion", {
  targetMuscles: ["biceps"],
});
const rackPull = planCandidate("Barbell Rack Pull", "hip-hinge", {
  targetMuscles: ["back"],
});
const sumo = planCandidate("Barbell Sumo Deadlift", "hip-hinge", {
  targetMuscles: ["back"],
});
const squat = planCandidate("Barbell Back Squat", "knee-dominant", {
  targetMuscles: ["quadriceps"],
});
const lunge = planCandidate("Dumbbell Lunge", "knee-dominant", {
  targetMuscles: ["quadriceps"],
});
const plank = planCandidate("Plank", "isometric-hold", {
  modality: "isometric",
  targetMuscles: ["abdominals"],
});
const bike = planCandidate("Stationary Bike", "locomotion", {
  modality: "cardio",
  targetMuscles: ["quadriceps"],
});

const ALL = [
  bench,
  incline,
  fly,
  overheadPress,
  lateralRaise,
  pushdown,
  closeGripPress,
  pulldown,
  chinUp,
  barbellRow,
  rearDeltRow,
  shrug,
  curl,
  rackPull,
  sumo,
  squat,
  lunge,
  plank,
  bike,
];
const lookup = lookupOf(ALL);
const day = (...rows: ReturnType<typeof planCandidate>[]) => ({
  exercises: rows.map((row) => ({ exerciseId: row.exerciseId })),
});

describe("groupsOf", () => {
  it("reads the group from the pattern and from the muscle", () => {
    expect([...groupsOf(bench)]).toEqual(["chest"]);
    expect([...groupsOf(fly)]).toEqual(["chest"]);
    expect([...groupsOf(overheadPress)]).toEqual(["shoulders"]);
    expect([...groupsOf(lateralRaise)]).toEqual(["shoulders"]);
    expect([...groupsOf(shrug)]).toEqual(["traps"]);
    expect([...groupsOf(squat)]).toEqual(["legs"]);
    expect([...groupsOf(plank)]).toEqual(["abs"]);
  });

  it("counts biceps and triceps only for arm isolation", () => {
    expect([...groupsOf(curl)]).toEqual(["biceps"]);
    expect([...groupsOf(pushdown)]).toEqual(["triceps"]);
    // A chin-up is filed under biceps and a close-grip press under triceps,
    // and neither is the curl or the extension the arm superset stands for.
    expect(groupsOf(chinUp).has("biceps")).toBe(false);
    expect([...groupsOf(chinUp)]).toEqual(["back"]);
    expect(groupsOf(closeGripPress).has("triceps")).toBe(false);
  });

  it("does not count a hinge as back or a rear-delt row as shoulders", () => {
    expect(groupsOf(rackPull).has("back")).toBe(false);
    expect([...groupsOf(sumo)]).toEqual(["legs"]);
    expect(groupsOf(rearDeltRow).has("shoulders")).toBe(false);
    expect([...groupsOf(rearDeltRow)]).toEqual(["back"]);
  });

  it("counts cardio for nothing, however it is tagged", () => {
    expect([...groupsOf(bike)]).toEqual([]);
  });

  it("falls back to the pattern when the muscles are unknown", () => {
    const bare = planCandidate("Some Bench Press", "horizontal-push");
    expect([...groupsOf(bare)]).toEqual(["chest"]);
    const empty = planCandidate("Some Shrug", "scapular-elevation", {
      targetMuscles: [],
    });
    expect([...groupsOf(empty)]).toEqual(["traps"]);
  });

  it("reads a custom exercise's specific muscle, which is all it carries", () => {
    // A custom exercise is written with `primary` muscles only, so the slug is
    // the specific muscle, not the broad group.
    const custom = planCandidate("My Machine Press", "horizontal-push", {
      targetMuscles: ["pectoralis-major"],
    });
    const customRaise = planCandidate("My Cable Raise", "other", {
      targetMuscles: ["lateral-deltoids"],
    });
    expect(groupsOf(custom).has("chest")).toBe(true);
    // The pattern is unclassified and the bucket is not push or arms, so a
    // shoulders tag alone does not count.
    expect(groupsOf(customRaise).has("shoulders")).toBe(false);
    const customPress = planCandidate("My Shoulder Press", "vertical-push", {
      targetMuscles: ["anterior-deltoids"],
    });
    expect(groupsOf(customPress).has("shoulders")).toBe(true);
  });
});

describe("classifyDay", () => {
  it("names a push, pull and leg day by their majority", () => {
    expect(
      classifyDay(day(bench, incline, overheadPress, pushdown).exercises, lookup),
    ).toBe("push");
    expect(classifyDay(day(pulldown, barbellRow, shrug, curl).exercises, lookup)).toBe(
      "pull",
    );
    expect(classifyDay(day(sumo, squat, lunge, plank).exercises, lookup)).toBe("legs");
  });

  it("keeps a push day a push day with one stray pull", () => {
    expect(
      classifyDay(day(bench, incline, overheadPress, rearDeltRow).exercises, lookup),
    ).toBe("push");
  });

  it("keeps a pull day a pull day with one rack pull among three pulls", () => {
    expect(
      classifyDay(day(pulldown, barbellRow, chinUp, rackPull).exercises, lookup),
    ).toBe("pull");
  });

  it("counts a shrug and a curl as pull work, so one pulldown and a rack pull still make a pull day", () => {
    expect(
      classifyDay(day(pulldown, rackPull, shrug, curl, curl).exercises, lookup),
    ).toBe("pull");
  });

  it("counts a lateral raise, a fly and a pushdown as push work", () => {
    expect(
      classifyDay(day(bench, rackPull, lateralRaise, fly, pushdown).exercises, lookup),
    ).toBe("push");
  });

  it("leaves a full-body day and an upper day unclassified", () => {
    const fullBody = day(squat, bench, sumo, barbellRow, curl, plank);
    expect(classifyDay(fullBody.exercises, lookup)).toBeNull();
    const upper = day(bench, barbellRow, incline, pulldown, pushdown, curl);
    expect(classifyDay(upper.exercises, lookup)).toBeNull();
  });

  it("leaves a day that mixes two kinds of work unclassified, however it is weighted", () => {
    // The upper day behind the reported refusal: four presses and extensions
    // against three pulls is a majority of one, not a push day.
    const upper = day(
      bench,
      barbellRow,
      incline,
      chinUp,
      closeGripPress,
      pushdown,
      curl,
    );
    expect(classifyDay(upper.exercises, lookup)).toBeNull();
    // A full-body day cut to a squat, a deadlift and a press is not a leg day.
    expect(classifyDay(day(squat, sumo, bench).exercises, lookup)).toBeNull();
    // Two opposing rows are no longer a stray one.
    expect(
      classifyDay(
        day(bench, incline, overheadPress, barbellRow, curl).exercises,
        lookup,
      ),
    ).toBeNull();
    expect(
      classifyDay(day(squat, sumo, lunge, bench, curl).exercises, lookup),
    ).toBeNull();
  });

  it("takes a kind from the day's name when the rows have a plain majority for it", () => {
    const ambiguous = day(
      bench,
      incline,
      overheadPress,
      lateralRaise,
      barbellRow,
      curl,
    );
    expect(classifyDay(ambiguous.exercises, lookup)).toBeNull();
    expect(classifyDay(ambiguous.exercises, lookup, "Push A")).toBe("push");
    expect(classifyDay(ambiguous.exercises, lookup, "Pull A")).toBeNull();
    expect(classifyDay(ambiguous.exercises, lookup, "Upper")).toBeNull();

    const pull = day(chinUp, barbellRow, rackPull, sumo, shrug, curl, curl);
    expect(classifyDay(pull.exercises, lookup)).toBeNull();
    expect(classifyDay(pull.exercises, lookup, "Pull")).toBe("pull");

    const legs = day(squat, sumo, lunge, bench, curl);
    expect(classifyDay(legs.exercises, lookup, "Leg day")).toBe("legs");
    expect(classifyDay(legs.exercises, lookup, "Legs")).toBe("legs");
    expect(classifyDay(legs.exercises, lookup, "Lower")).toBeNull();
  });

  it("takes nothing from a name that claims two kinds or none", () => {
    const mixed = day(bench, incline, overheadPress, barbellRow, curl);
    expect(classifyDay(mixed.exercises, lookup, "Push / Pull")).toBeNull();
    expect(classifyDay(mixed.exercises, lookup, "Full body B")).toBeNull();
    expect(classifyDay(mixed.exercises, lookup, "")).toBeNull();
    expect(classifyDay(mixed.exercises, lookup, null)).toBeNull();
  });

  it("does not let a squat and a hinge alone settle a day that also presses", () => {
    expect(classifyDay(day(squat, sumo, overheadPress).exercises, lookup)).toBeNull();
  });

  it("ignores cardio and unknown rows", () => {
    const withBike = day(bench, incline, bike);
    expect(classifyDay(withBike.exercises, lookup)).toBe("push");
    expect(
      classifyDay(
        [...withBike.exercises, { exerciseId: "00000000-0000-4000-a000-ffffffffffff" }],
        lookup,
      ),
    ).toBe("push");
    expect(classifyDay([], lookup)).toBeNull();
  });

  it("still calls a lower day with a carry and core a leg day", () => {
    const carry = planCandidate("Farmer Carry", "loaded-carry");
    const withCarry = lookupOf([...ALL, carry]);
    expect(classifyDay(day(squat, sumo, carry, plank).exercises, withCarry)).toBe(
      "legs",
    );
  });
});

describe("isSplitWeek", () => {
  const push = day(bench, overheadPress, pushdown);
  const pull = day(pulldown, barbellRow, shrug, curl);
  const legs = day(squat, sumo, plank);
  const upper = day(bench, barbellRow, incline, chinUp, closeGripPress, pushdown, curl);
  const rest = { isRest: true, exercises: [] };

  it("is a week with a push, a pull and a legs day, rest days aside", () => {
    expect(isSplitWeek([push, rest, pull, legs, push], lookup)).toBe(true);
  });

  it("is not a week missing one of the three", () => {
    expect(isSplitWeek([push, pull, push, pull], lookup)).toBe(false);
    expect(isSplitWeek([push, legs], lookup)).toBe(false);
    expect(isSplitWeek([], lookup)).toBe(false);
  });

  it("is not an upper and lower week or a full-body week", () => {
    expect(isSplitWeek([upper, legs, upper, legs], lookup)).toBe(false);
    const fullBody = day(squat, bench, sumo, barbellRow, curl, plank);
    expect(isSplitWeek([fullBody, fullBody, fullBody], lookup)).toBe(false);
  });
});

describe("missingGroups", () => {
  it("reproduces the reported chest-only push day", () => {
    const prodPush = day(bench, incline, closeGripPress, fly);
    expect(missingGroups(prodPush, lookup)).toEqual(["shoulders", "triceps"]);
  });

  it("reproduces the reported pull day with no biceps and no traps", () => {
    const prodPull = day(chinUp, barbellRow, rackPull, rearDeltRow);
    expect(missingGroups(prodPull, lookup)).toEqual(["biceps", "traps"]);
  });

  it("reproduces the reported leg day with no abs", () => {
    const prodLegs = day(sumo, squat, lunge);
    expect(missingGroups(prodLegs, lookup)).toEqual(["abs"]);
  });

  it("is empty for a covered day of each kind", () => {
    expect(missingGroups(day(bench, overheadPress, pushdown), lookup)).toEqual([]);
    expect(missingGroups(day(pulldown, barbellRow, shrug, curl), lookup)).toEqual([]);
    expect(missingGroups(day(sumo, squat, plank), lookup)).toEqual([]);
  });

  it("is empty for a day that is not classified", () => {
    expect(missingGroups(day(squat, bench, sumo, barbellRow), lookup)).toEqual([]);
  });

  it("returns the groups in the order the day kind requires them", () => {
    const order = missingGroups(day(bench, incline), lookup);
    expect(order).toEqual(REQUIRED_GROUPS.push.filter((group) => group !== "chest"));
  });
});

describe("coreOnUpperSplit", () => {
  it("is true for a push or pull day with a core row", () => {
    expect(coreOnUpperSplit(day(bench, incline, overheadPress, plank), lookup)).toBe(
      true,
    );
    expect(coreOnUpperSplit(day(pulldown, barbellRow, shrug, plank), lookup)).toBe(
      true,
    );
  });

  it("is false for a leg day with core, a full-body day, or a day without it", () => {
    expect(coreOnUpperSplit(day(sumo, squat, plank), lookup)).toBe(false);
    expect(coreOnUpperSplit(day(squat, bench, sumo, barbellRow, plank), lookup)).toBe(
      false,
    );
    expect(coreOnUpperSplit(day(bench, incline, overheadPress), lookup)).toBe(false);
  });
});
