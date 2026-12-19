import { describe, expect, it } from "vitest";

import {
  BODY_REGIONS,
  MUSCLE_REGIONS,
  REGION_NAMES,
  contributorsByRegion,
  levelsOf,
  loadByRegion,
  rankRegions,
  summarizeRegions,
  type BodyRegion,
  type MuscleLoadRow,
} from "@/domain/muscles/body-regions";
import { MUSCLE_VOCABULARY } from "@/server/imports/opengym/taxonomy";

/**
 * Folding CycleFit's muscle vocabulary onto the body the map can draw.
 *
 * The mapping table is the risky part of the stats screen, and it is risky in a
 * quiet way: a muscle nobody mapped does not throw, it just never gets a
 * colour, and the map reads as "you have not trained your back" instead of "I
 * do not know where the latissimus dorsi is". The integration suite holds the
 * table against the vocabulary actually in the database; these cases hold the
 * arithmetic it feeds.
 */

const row = (over: Partial<MuscleLoadRow> = {}): MuscleLoadRow => ({
  exerciseId: "ex-1",
  exerciseName: "Bench Press",
  sets: 3,
  muscleSlug: "chest",
  role: "target",
  ...over,
});

describe("the region table", () => {
  it("only ever names a region the artwork has a path for", () => {
    const regions = new Set<string>(BODY_REGIONS);
    for (const [slug, region] of Object.entries(MUSCLE_REGIONS)) {
      if (region === null) continue;
      expect(regions.has(region), `${slug} maps to an undrawable region`).toBe(true);
    }
  });

  it("names every region it can draw", () => {
    for (const region of BODY_REGIONS) {
      expect(REGION_NAMES[region]).toBeTruthy();
    }
  });

  it("maps the broad groups the target role uses", () => {
    // These sixteen are the whole vocabulary of `role = 'target'`, so a gap
    // here is a gap in every map: nothing else carries the primary claim of an
    // exercise the workbook filed under a body part.
    const targetGroups = [
      "abdominals",
      "abductors",
      "adductors",
      "back",
      "biceps",
      "calves",
      "chest",
      "forearms",
      "glutes",
      "hamstrings",
      "hip-flexors",
      "quadriceps",
      "shins",
      "shoulders",
      "trapezius",
      "triceps",
    ];
    for (const slug of targetGroups) {
      expect(MUSCLE_REGIONS[slug], `${slug} is unmapped`).toBeTruthy();
    }
  });

  it("draws every muscle the openGym import can file an exercise under", () => {
    // The import maps every upstream muscle onto this vocabulary, so a muscle
    // here without a region would be a trained muscle the map never colours.
    for (const slug of Object.keys(MUSCLE_VOCABULARY)) {
      expect(MUSCLE_REGIONS[slug], `${slug} is unmapped`).toBeTruthy();
    }
  });
});

describe("loadByRegion", () => {
  it("counts one exercise's strongest claim on a region, not every claim", () => {
    // The workbook files a lat pulldown under `back` AND names the latissimus
    // dorsi beneath it. Both fold onto the upper back; summing them would count
    // the same three sets twice.
    const load = loadByRegion([
      row({ muscleSlug: "back", role: "target" }),
      row({ muscleSlug: "latissimus-dorsi", role: "primary" }),
      row({ muscleSlug: "rhomboids", role: "secondary" }),
    ]);

    expect(load["upper-back"]).toBe(3);
  });

  it("adds the claims of different exercises", () => {
    const load = loadByRegion([
      row({ exerciseId: "a", muscleSlug: "chest", sets: 3 }),
      row({ exerciseId: "b", muscleSlug: "chest", sets: 2 }),
    ]);

    expect(load.chest).toBe(5);
  });

  it("weighs a supporting muscle below a prime mover", () => {
    const load = loadByRegion([
      row({ muscleSlug: "chest", role: "primary", sets: 5 }),
      row({ muscleSlug: "triceps", role: "secondary", sets: 5 }),
    ]);

    expect(load.chest).toBe(5);
    expect(load.triceps).toBeCloseTo(2);
  });

  it("drops tertiary claims rather than smearing every map", () => {
    const load = loadByRegion([row({ muscleSlug: "quadriceps", role: "tertiary" })]);

    expect(load.quadriceps).toBeUndefined();
  });

  it("ignores a muscle it cannot place and sets it cannot count", () => {
    const load = loadByRegion([
      row({ muscleSlug: "not-a-muscle" }),
      row({ exerciseId: "b", muscleSlug: "chest", sets: 0 }),
    ]);

    expect(Object.keys(load)).toHaveLength(0);
  });
});

describe("levelsOf", () => {
  it("shades relative to the hardest-worked region in the same window", () => {
    const levels = levelsOf({ chest: 12, biceps: 3, calves: 1 });

    expect(levels.chest).toBe(4);
    expect(levels.biceps).toBe(1);
    expect(levels.calves).toBe(1);
    expect(levels.gluteal).toBe(0);
  });

  it("gives any work at all a visible bucket", () => {
    // 0.4 effective sets against 100 rounds to nothing on a linear scale; the
    // point of the floor is that "trained a little" must not draw as "never".
    const levels = levelsOf({ chest: 100, serratus: 0.4 });

    expect(levels.serratus).toBe(1);
  });

  it("shades an empty window as nothing rather than dividing by zero", () => {
    const levels = levelsOf({});

    expect(Object.values(levels).every((level) => level === 0)).toBe(true);
  });
});

describe("rankRegions", () => {
  it("puts the hardest-worked first and the untrained in body order", () => {
    const { worked, missed } = rankRegions({ calves: 2, chest: 9, biceps: 4 });

    expect(worked).toEqual<BodyRegion[]>(["chest", "biceps", "calves"]);
    expect(missed[0]).toBe("trapezius");
    expect(missed).not.toContain("chest");
  });
});

describe("contributorsByRegion", () => {
  it("names what put the work into a region, heaviest first", () => {
    const contributors = contributorsByRegion([
      row({ exerciseId: "a", exerciseName: "Push-up", muscleSlug: "chest", sets: 2 }),
      row({
        exerciseId: "b",
        exerciseName: "Bench Press",
        muscleSlug: "chest",
        sets: 4,
      }),
      row({
        exerciseId: "b",
        exerciseName: "Bench Press",
        muscleSlug: "triceps",
        role: "secondary",
        sets: 4,
      }),
    ]);

    expect(contributors.chest?.map((entry) => entry.exerciseName)).toEqual([
      "Bench Press",
      "Push-up",
    ]);
    expect(contributors.triceps?.[0]?.sets).toBeCloseTo(1.6);
  });
});

describe("summarizeRegions", () => {
  /**
   * The route reads both answers from one fold. That is only safe while it
   * gives the same answers the two functions give separately — this is the
   * case that stops the shortcut drifting away from what it shortcuts.
   */
  it("agrees with the two readings it folds together", () => {
    const rows = [
      row({ exerciseId: "a", exerciseName: "Bench Press", muscleSlug: "chest" }),
      row({
        exerciseId: "a",
        exerciseName: "Bench Press",
        muscleSlug: "triceps",
        role: "secondary",
      }),
      row({
        exerciseId: "b",
        exerciseName: "Push-up",
        muscleSlug: "chest",
        sets: 5,
      }),
      row({ exerciseId: "c", exerciseName: "Plank", muscleSlug: "abdominals" }),
    ];

    const summary = summarizeRegions(rows);

    expect(summary.load).toEqual(loadByRegion(rows));
    expect(summary.contributors).toEqual(contributorsByRegion(rows));
  });

  it("has nothing to report for no rows", () => {
    expect(summarizeRegions([])).toEqual({ load: {}, contributors: {} });
  });
});
