import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  BUILT_IN_CARDIO_SLUGS,
  CARDIO_EQUIPMENT_PREFERENCE,
  isLowImpactCardio,
  pickCardioExercise,
  pickLowImpactCardio,
} from "@/domain/planning/cardio-block";
import type { PlanCandidate } from "@/domain/planning/contract";
import {
  benchAngleOf,
  hingeStyleOf,
  isCloseGrip,
  isLateralRaise,
  type HingeStyle,
} from "@/domain/planning/exercise-name-traits";
import { GYM_TYPES } from "@/lib/onboarding/equipment-presets";
import { BUILTIN_DUPLICATES, loadBundle } from "@/server/imports/opengym/importer";
import { toCatalogRow, type CatalogRowSpec } from "@/server/imports/opengym/taxonomy";

/**
 * The name heuristics and the cardio picks over the real openGym catalog.
 *
 * The planner reads a bench angle, a hinge and a close grip from an exercise's
 * name, and picks the cardio block's machine row by name and slug. The counts
 * below are what the pinned bundle holds, so a word list that stops matching an
 * openGym spelling, or a refreshed bundle that spells a lift differently, shows
 * up here as a changed number rather than as a plan that quietly lost its
 * Romanian deadlift.
 */

const BUNDLE = loadBundle();
const ROWS: CatalogRowSpec[] = BUNDLE.entries.map((entry) =>
  toCatalogRow(entry, BUNDLE.commit),
);
const rank1 = (row: CatalogRowSpec) => row.patterns[0]?.slug;
const namesOn = (pattern: string) =>
  ROWS.filter((row) => rank1(row) === pattern).map((row) => row.name);

function tally<T extends string>(names: readonly string[], read: (name: string) => T) {
  const counts: Partial<Record<T, number>> = {};
  for (const name of names) {
    const key = read(name);
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

describe("bench angle over the openGym names", () => {
  it("reads every incline and decline name the catalog writes", () => {
    const names = ROWS.map((row) => row.name);
    expect(tally(names, benchAngleOf)).toEqual({
      flat: 4168,
      incline: 155,
      decline: 66,
    });
    // Every name that says incline or decline reads as that angle.
    for (const name of names) {
      if (/\bincline\b/i.test(name)) expect(benchAngleOf(name), name).toBe("incline");
      else if (/\bdecline\b/i.test(name))
        expect(benchAngleOf(name), name).toBe("decline");
    }
  });

  it("gives the chest presses an incline and a decline to plan", () => {
    expect(tally(namesOn("horizontal-push"), benchAngleOf)).toEqual({
      flat: 280,
      incline: 54,
      decline: 25,
    });
  });

  it("reads the hyphenated close grip the catalog writes", () => {
    expect(isCloseGrip("Barbell Close-Grip Bench Press")).toBe(true);
    expect(isCloseGrip("Smith Machine Decline Close Grip Bench Press")).toBe(true);
    expect(isCloseGrip("Sled Closer Hack Squat")).toBe(false);
    expect(namesOn("horizontal-push").filter(isCloseGrip)).toHaveLength(18);
  });
});

describe("hinge style over the openGym names", () => {
  const hinges = namesOn("hip-hinge");

  it("finds every hinge style the leg day plans", () => {
    expect(tally(hinges, hingeStyleOf)).toEqual({
      romanian: 51,
      sumo: 12,
      conventional: 9,
      "rack-pull": 2,
      "other-deadlift": 49,
      other: 200,
    });
  });

  it("counts the Romanian and stiff-leg names the catalog writes", () => {
    const names = ROWS.map((row) => row.name);
    expect(names.filter((name) => /\bromanian\b/i.test(name))).toHaveLength(27);
    expect(names.filter((name) => /\bstiff[- ]leg/i.test(name))).toHaveLength(20);
  });

  it("reads every Romanian, RDL, stiff- or straight-leg deadlift as the Romanian family", () => {
    const romanianByName = hinges.filter(
      (name) =>
        /\brdl\b/i.test(name) ||
        (/\b(?:romanian|stiff[- ]leg|straight[- ]leg)/i.test(name) &&
          /\bdeadlift\b/i.test(name)),
    );
    const notRomanian = romanianByName.filter(
      (name) => hingeStyleOf(name) !== "romanian",
    );

    // Only a stretch, or a hinge chained to another lift, is something else.
    expect(notRomanian.sort()).toEqual(
      [
        "Band Single Stiff Leg Deadlift with Single Arm Row",
        "Barbell Complex Stiff Leg Deadlift Clean Step",
        "Dumbbell RDL and Bent Over Row",
        "Dumbbell RDL Stretch",
        "Dumbbell RDL to Jump Shrug",
        "Dumbbell Romanian Deadlift to Squat",
        "Kettlebell Romanian Deadlift to Squat",
        "Resistance Band Single Stiff Leg Deadlift with Single Arm Row",
      ].sort(),
    );
    expect(notRomanian.every((name) => hingeStyleOf(name) === "other")).toBe(true);
  });

  it.each<[string, HingeStyle]>([
    ["Dumbbell Stiff Leg Deadlift", "romanian"],
    ["Barbell Straight Leg Deadlift", "romanian"],
    ["Barbell Sumo Romanian Deadlift", "romanian"],
    ["Barbell Sumo Deadlift", "sumo"],
    ["Smith Deadlift", "conventional"],
    ["Lever Deadlift", "conventional"],
    ["EZ Barbell Deadlift with Biceps Curl", "other"],
    ["Barbell Stiff Leg Good Morning", "other"],
    ["Barbell Clean Deadlift", "other-deadlift"],
  ])("reads %s as %s", (name, style) => {
    expect(hingeStyleOf(name)).toBe(style);
  });

  it("never reads a sit-up named for a Roman chair as a hinge", () => {
    expect(hingeStyleOf("Romanian Chair Sit Up v. 2")).toBe("other");
  });
});

describe("lateral raise over the openGym names", () => {
  it("leaves the rear-delt raises to the rows", () => {
    expect(isLateralRaise("Dumbbell Rear Lateral Raise")).toBe(false);
    expect(isLateralRaise("Dumbbell Chest Supported Lateral Raises")).toBe(true);
    expect(namesOn("shoulder-abduction").filter(isLateralRaise)).toHaveLength(51);
  });
});

// ---------------------------------------------------------------------------
// The cardio block over the imported cardio and the built-in rows
// ---------------------------------------------------------------------------

/** The eight built-in rows, read from the migrations that insert them. */
function builtInCardio(): PlanCandidate[] {
  const sql = [
    "drizzle/0025_cardio-catalog-and-profile-toggle.sql",
    "drizzle/0026_low-impact-cardio-catalog.sql",
  ]
    .map((file) => readFileSync(file, "utf8"))
    .join("\n");
  const equipmentById = new Map(
    [
      ...sql.matchAll(
        /\('019a0000-0000-7000-8000-(00000000c0\d\d)'::uuid, '([a-z-]+)'\)/g,
      ),
    ].map((match) => [match[1] as string, match[2] as string]),
  );
  return [
    ...sql.matchAll(
      /\('019a0000-0000-7000-8000-(00000000c0\d\d)', '([^']+)', '([a-z][a-z0-9-]*)'/g,
    ),
  ].map(([, id, name, slug]) => {
    const equipmentSlug = equipmentById.get(id as string);
    if (!equipmentSlug) throw new Error(`no equipment for built-in ${String(slug)}`);
    return {
      exerciseId: `builtin-${String(slug)}`,
      name: name as string,
      slug: slug as string,
      modality: "cardio",
      laterality: "bilateral",
      difficulty: "beginner",
      patternSlug: "locomotion",
      equipmentSlug,
    };
  });
}

const BUILT_INS = builtInCardio();
const BUILT_IN_SLUGS = new Set<string>(BUILT_IN_CARDIO_SLUGS);

/**
 * The imported cardio rows as the pool reads them, without the entries the
 * importer skips as copies of a built-in. A stem a built-in already holds is
 * suffixed, as the importer does, so no imported row carries a built-in slug.
 */
const IMPORTED: PlanCandidate[] = BUNDLE.entries
  .filter((entry) => !(entry.id in BUILTIN_DUPLICATES))
  .map((entry) => ({ id: entry.id, row: toCatalogRow(entry, BUNDLE.commit) }))
  .filter(({ row }) => row.modality === "cardio")
  .map(({ id, row }) => ({
    exerciseId: `opengym-${id}`,
    name: row.name,
    slug: BUILT_IN_SLUGS.has(row.slugStem) ? `${row.slugStem}-2` : row.slugStem,
    modality: row.modality,
    laterality: row.laterality,
    difficulty: row.difficulty,
    patternSlug: row.patterns[0]?.slug ?? "locomotion",
    equipmentSlug: row.equipment[0]?.slug ?? "bodyweight",
  }));

/**
 * The whole cardio catalog, imported rows first: the pool sorts easiest first
 * and then by name, and every row here is a beginner, so the order a real pool
 * comes in is the alphabet. Putting the imports ahead is the harder case.
 */
const CARDIO = [...IMPORTED, ...BUILT_INS];
const BY_NAME = [...CARDIO].sort((a, b) => a.name.localeCompare(b.name));

const on = (pool: readonly PlanCandidate[], ...equipment: string[]) =>
  pool.filter((candidate) => equipment.includes(candidate.equipmentSlug));

describe("the cardio block over the openGym catalog", () => {
  it("reads the eight built-in rows from their migrations", () => {
    expect(BUILT_INS.map((row) => row.slug).sort()).toEqual(
      [...BUILT_IN_CARDIO_SLUGS].sort(),
    );
    expect(IMPORTED.some((row) => BUILT_IN_SLUGS.has(row.slug ?? ""))).toBe(false);
  });

  it.each([
    ["treadmill", "treadmill-walk-run"],
    ["stationary-bike", "stationary-bike"],
    ["rowing-machine", "rowing-machine"],
    ["bodyweight", "brisk-walk-or-easy-jog"],
  ])("opens a day on the built-in %s row", (machine, slug) => {
    expect(CARDIO_EQUIPMENT_PREFERENCE).toContain(machine);
    for (const pool of [CARDIO, BY_NAME]) {
      expect(pickCardioExercise(on(pool, machine))?.slug).toBe(slug);
    }
  });

  it.each([
    ["treadmill", "incline-treadmill-walk-12-3-30"],
    ["stationary-bike", "stationary-bike"],
    ["elliptical", "elliptical"],
    ["bodyweight", "brisk-flat-walk"],
    ["arm-ergometer", "arm-ergometer"],
  ])("gives a leg day the built-in low-impact %s row", (machine, slug) => {
    for (const pool of [CARDIO, BY_NAME]) {
      expect(pickLowImpactCardio(on(pool, machine))?.slug).toBe(slug);
    }
  });

  it("keeps the built-in elliptical ahead of an imported cross trainer that reads as a bike", () => {
    for (const pool of [CARDIO, BY_NAME]) {
      expect(pickLowImpactCardio(on(pool, "elliptical", "bodyweight"))?.slug).toBe(
        "elliptical",
      );
    }
  });

  it("finds no low-impact row on a machine without a built-in one", () => {
    for (const machine of ["rowing-machine", "stepmill", "ski-erg", "jump-rope"]) {
      expect(pickLowImpactCardio(on(CARDIO, machine)), machine).toBeUndefined();
    }
  });

  it("reads only gentle machine work among the imported rows as low-impact", () => {
    expect(
      IMPORTED.filter(isLowImpactCardio)
        .map((row) => row.name)
        .sort(),
    ).toEqual([
      "Cycle Cross Trainer",
      "Elliptical Machine Skiing",
      "Stationary Bike Walk",
    ]);
    // A stepmill is a staircase, whatever else its name says.
    const stepmill = on(IMPORTED, "stepmill");
    expect(stepmill.length).toBeGreaterThan(0);
    expect(stepmill.some(isLowImpactCardio)).toBe(false);
  });

  it.each(GYM_TYPES.map((gym) => [gym.id, gym.slugs] as const))(
    "plans only built-in cardio on the %s preset",
    (_id, slugs) => {
      for (const pool of [CARDIO, BY_NAME]) {
        const owned = on(pool, ...slugs);
        const standard = pickCardioExercise(owned);
        const lowImpact = pickLowImpactCardio(owned);
        expect(BUILT_IN_SLUGS.has(standard?.slug ?? "")).toBe(true);
        expect(BUILT_IN_SLUGS.has(lowImpact?.slug ?? "")).toBe(true);
      }
    },
  );
});
