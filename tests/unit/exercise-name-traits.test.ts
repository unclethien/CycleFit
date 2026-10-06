import { describe, expect, it } from "vitest";

import {
  benchAngleOf,
  hingeStyleOf,
  isCloseGrip,
  kneeStyleOf,
  variationPenalty,
} from "@/domain/planning/exercise-name-traits";

describe("benchAngleOf", () => {
  it("reads the bench angle a press is named for", () => {
    expect(benchAngleOf("Barbell Bench Press")).toBe("flat");
    expect(benchAngleOf("Double Dumbbell Incline Bench Press")).toBe("incline");
    expect(benchAngleOf("Barbell Decline Bench Press")).toBe("decline");
  });

  it("reads a cable fly's line of pull as the angle it trains", () => {
    expect(benchAngleOf("Double Cable Low to High Chest Fly")).toBe("incline");
    expect(benchAngleOf("Double Cable High to Low Chest Fly")).toBe("decline");
    expect(benchAngleOf("Double Cable Chest Fly")).toBe("flat");
  });
});

describe("isCloseGrip", () => {
  it("spots a close-grip press", () => {
    expect(isCloseGrip("Barbell Close Grip Bench Press")).toBe(true);
    expect(isCloseGrip("Barbell Bench Press")).toBe(false);
  });
});

describe("hingeStyleOf", () => {
  it("tells the deadlifts and the rack pull apart", () => {
    expect(hingeStyleOf("Barbell Sumo Deadlift")).toBe("sumo");
    expect(hingeStyleOf("Kettlebell Sumo Deadlift")).toBe("sumo");
    expect(hingeStyleOf("Barbell Romanian Deadlift")).toBe("romanian");
    expect(hingeStyleOf("Barbell Stiff Legged Deadlift")).toBe("romanian");
    expect(hingeStyleOf("Barbell Single Leg Romanian Deadlift")).toBe("romanian");
    expect(hingeStyleOf("Barbell Rack Pull")).toBe("rack-pull");
    expect(hingeStyleOf("Trap Bar Rack Pull")).toBe("rack-pull");
    expect(hingeStyleOf("Barbell Block Pull Deadlift")).toBe("rack-pull");
  });

  it("reads a deadlift named only for its equipment as conventional", () => {
    expect(hingeStyleOf("Barbell Conventional Deadlift")).toBe("conventional");
    expect(hingeStyleOf("Barbell Deadlift")).toBe("conventional");
    expect(hingeStyleOf("Trap Bar Deadlift")).toBe("conventional");
  });

  it("files the rest of the deadlift family and the non-deadlifts apart", () => {
    for (const name of [
      "Barbell Deficit Deadlift",
      "Barbell Halting Deadlift",
      "Barbell Snatch Grip Deadlift",
      "Single Arm Barbell Suitcase Deadlift",
      "Trap Bar Staggered Stance Deadlift",
    ]) {
      expect(hingeStyleOf(name)).toBe("other-deadlift");
    }
    expect(hingeStyleOf("Barbell Good Morning")).toBe("other");
    expect(hingeStyleOf("Barbell Power Clean")).toBe("other");
    expect(hingeStyleOf("Barbell Sumo Back Squat")).toBe("other");
    expect(hingeStyleOf("Kettlebell Sumo Deadlift High Pull")).toBe("other");
  });
});

describe("kneeStyleOf", () => {
  it("reads a bilateral squat whatever the bar position", () => {
    for (const name of [
      "Barbell High Bar Back Squat",
      "Barbell Box Back Squat",
      "Barbell Sumo Back Squat",
      "Barbell Front Rack Squat",
      "Dumbbell Goblet Squat",
      "Barbell Squat",
      "Bodyweight Squat",
    ]) {
      expect(kneeStyleOf(name)).toBe("squat");
    }
  });

  it("reads a split squat, Bulgarian included", () => {
    expect(kneeStyleOf("Barbell Back Rack Split Squat")).toBe("split-squat");
    expect(kneeStyleOf("Barbell Back Rack Bulgarian Split Squat")).toBe("split-squat");
  });

  it("reads a lunge or a step-up", () => {
    expect(kneeStyleOf("Barbell Lunge")).toBe("lunge-or-step-up");
    expect(kneeStyleOf("Barbell Reverse Lunge")).toBe("lunge-or-step-up");
    expect(kneeStyleOf("Dumbbell Step Up")).toBe("lunge-or-step-up");
    expect(kneeStyleOf("Bulgarian Bag Step Up")).toBe("lunge-or-step-up");
  });

  it("keeps single-leg, lateral and plyometric squats out of the squat family", () => {
    for (const name of [
      "Barbell Back Rack Pistol Squat",
      "Bodyweight Skater Squat",
      "Barbell Back Rack Cossack Squat",
      "Dumbbell Lateral Squat",
      "Bodyweight Curtsy Squat",
      "Bodyweight Single Leg Squat",
      "Bodyweight Squat Jump",
      "Barbell Back Rack Cyclist Squat",
      "Barbell Front Rack Squat to Press",
      "Bodyweight Alternating Split Squat Jump",
      "Tire Leg Press",
    ]) {
      expect(kneeStyleOf(name)).toBe("other");
    }
  });
});

describe("variationPenalty", () => {
  it("is zero for the plain lift and counts each variation marker", () => {
    expect(variationPenalty("Barbell Bench Press")).toBe(0);
    expect(variationPenalty("Alternating Double Dumbbell Bench Press")).toBe(1);
    expect(
      variationPenalty("Alternating Double Kettlebell Bottoms Up Incline Bench Press"),
    ).toBe(2);
  });
});
