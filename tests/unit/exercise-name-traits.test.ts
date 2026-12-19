import { describe, expect, it } from "vitest";

import {
  benchAngleOf,
  hingeStyleOf,
  isChestPress,
  isCloseGrip,
  isFussyLift,
  isLateralRaise,
  isRow,
  isShoulderPress,
  isShrug,
  isVerticalPull,
  kneeStyleOf,
  variationPenalty,
  wordCount,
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

describe("hingeStyleOf over the openGym spellings", () => {
  it("reads a stiff- or straight-leg deadlift as the Romanian family", () => {
    expect(hingeStyleOf("Dumbbell Stiff Leg Deadlift")).toBe("romanian");
    expect(hingeStyleOf("Barbell Straight Leg Deadlift")).toBe("romanian");
    expect(hingeStyleOf("Barbell Sumo Romanian Deadlift")).toBe("romanian");
  });

  it("reads a stretch or a hinge chained to another lift as no hinge", () => {
    expect(hingeStyleOf("Dumbbell RDL Stretch")).toBe("other");
    expect(hingeStyleOf("Dumbbell RDL to Jump Shrug")).toBe("other");
    expect(hingeStyleOf("Dumbbell Romanian Deadlift to Squat")).toBe("other");
  });

  it("reads a Smith or lever deadlift as the plain pull from the floor", () => {
    expect(hingeStyleOf("Smith Deadlift")).toBe("conventional");
    expect(hingeStyleOf("Lever Deadlift")).toBe("conventional");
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

describe("variationPenalty over the openGym spellings", () => {
  it("marks alternate, one-arm and one-leg work", () => {
    expect(variationPenalty("Band Alternate Low Row with Twist")).toBe(1);
    expect(variationPenalty("Barbell One Arm Floor Press")).toBe(1);
    expect(variationPenalty("Barbell One Leg Squat")).toBe(1);
  });

  it("marks a second recording of a lift the catalog already holds", () => {
    expect(variationPenalty("Dumbbell Deadlift v. 2")).toBe(1);
    expect(variationPenalty("Air Squat (Version 2)")).toBe(1);
    expect(variationPenalty("Barbell Full Squat (Side POV)")).toBe(1);
    expect(variationPenalty("Barbell Deadlift (Back View)")).toBe(1);
    expect(variationPenalty("Deadlift Hips (Form Check)")).toBe(1);
    expect(variationPenalty("Kneeling Push-Up (Male)")).toBe(1);
  });

  it("marks household stand-ins for gym kit", () => {
    expect(variationPenalty("Bottle Weighted Front Squat")).toBe(1);
    expect(variationPenalty("Assisted Standing Triceps Extension (With Towel)")).toBe(
      1,
    );
    expect(variationPenalty("Biceps Curl Under Table")).toBe(1);
    expect(variationPenalty("Biceps Curl with Bed Sheet")).toBe(1);
    expect(variationPenalty("Seated Chest Press on a Chair")).toBe(1);
  });

  it("leaves real kit and real lifts alone", () => {
    for (const name of [
      "Lever Chair Squat",
      "Assisted Pull-Up",
      "Cable Low Fly",
      "Band Bench Press",
      "Barbell Bench Press",
      "Dumbbell Goblet Squat",
    ]) {
      expect(variationPenalty(name), name).toBe(0);
    }
  });
});

describe("wordCount", () => {
  it("counts the words of a name", () => {
    expect(wordCount("Squat")).toBe(1);
    expect(wordCount("Dumbbell Bench Press")).toBe(3);
    expect(wordCount("  Barbell   Curl ")).toBe(2);
  });
});

describe("isChestPress", () => {
  it("reads a bench, chest, floor, incline or decline press", () => {
    for (const name of [
      "Barbell Bench Press",
      "Lever Chest Press",
      "Dumbbell Floor Press",
      "Barbell Incline Press",
      "Smith Decline Bench Press",
    ]) {
      expect(isChestPress(name), name).toBe(true);
    }
  });

  it("leaves dips, push-ups and shoulder presses out", () => {
    for (const name of [
      "Assisted Chest Dip (Kneeling)",
      "Push-Up",
      "Lever Shoulder Press",
    ]) {
      expect(isChestPress(name), name).toBe(false);
    }
  });
});

describe("isRow", () => {
  it("reads a row", () => {
    expect(isRow("Cable Seated Row")).toBe(true);
    expect(isRow("Inverted Row")).toBe(true);
  });

  it("leaves upright, rear-delt and renegade rows and rear-delt raises out", () => {
    for (const name of [
      "Dumbbell Upright Row",
      "Rear Delt Row with Bed Sheet",
      "Kettlebell Renegade Row",
      "Barbell Incline Lying Rear Delt Raise",
    ]) {
      expect(isRow(name), name).toBe(false);
    }
  });
});

describe("isVerticalPull", () => {
  it("reads a pulldown, a pull-up or a chin-up", () => {
    for (const name of [
      "Cable Pulldown",
      "Assisted Pull-Up",
      "Chin-Up",
      "Weighted Chin Up",
    ]) {
      expect(isVerticalPull(name), name).toBe(true);
    }
  });

  it("leaves a pullover out", () => {
    expect(isVerticalPull("Barbell Pullover")).toBe(false);
  });
});

describe("isShoulderPress", () => {
  it("accepts the overhead, shoulder and Arnold presses a sheet would write", () => {
    expect(isShoulderPress("Barbell Overhead Press")).toBe(true);
    expect(isShoulderPress("Double Dumbbell Seated Overhead Press")).toBe(true);
    expect(isShoulderPress("Double Dumbbell Arnold Press")).toBe(true);
    expect(isShoulderPress("Machine Shoulder Press")).toBe(true);
  });

  it("refuses the leg-driven and mobility presses and the other lifts filed beside them", () => {
    expect(isShoulderPress("Barbell Push Press")).toBe(false);
    expect(isShoulderPress("Barbell Clean to Overhead Press")).toBe(false);
    expect(isShoulderPress("Barbell Z Press")).toBe(false);
    expect(isShoulderPress("Bodyweight Standing Wall Angels")).toBe(false);
    expect(isShoulderPress("Superband Assisted Dips")).toBe(false);
  });
});

describe("isLateralRaise", () => {
  it("accepts a lateral raise and refuses a prone one, which trains the rear delt", () => {
    expect(isLateralRaise("Double Dumbbell Lateral Raise")).toBe(true);
    expect(isLateralRaise("Double Dumbbell Seated Lateral Raise")).toBe(true);
    expect(isLateralRaise("Double Dumbbell Incline Bench Prone Lateral Raise")).toBe(
      false,
    );
  });

  it("refuses the lifts that share the shoulder-abduction pattern", () => {
    expect(isLateralRaise("Resistance Band Pull Apart")).toBe(false);
    expect(isLateralRaise("Battle Rope Clap")).toBe(false);
    expect(isLateralRaise("Double Plate Lu Raise")).toBe(false);
  });
});

describe("isShrug", () => {
  it("spots a shrug", () => {
    expect(isShrug("Barbell Shrug")).toBe(true);
    expect(isShrug("Barbell Bench Press")).toBe(false);
  });
});

describe("isFussyLift", () => {
  it("marks the variation markers and the awkward setups", () => {
    expect(isFussyLift("Single Arm Cable Lateral Raise")).toBe(true);
    expect(isFussyLift("Barbell Half Kneeling Overhead Press")).toBe(true);
    expect(isFussyLift("Double Dumbbell Tall Kneeling Shrug")).toBe(true);
    expect(isFussyLift("Barbell Clean to Overhead Press")).toBe(true);
  });

  it("leaves the plain lift alone", () => {
    expect(isFussyLift("Barbell Overhead Press")).toBe(false);
    expect(isFussyLift("Double Dumbbell Lateral Raise")).toBe(false);
  });
});
