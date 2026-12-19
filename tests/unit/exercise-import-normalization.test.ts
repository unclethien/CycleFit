import { describe, expect, it } from "vitest";

import { deriveModality } from "@/server/imports/exercise-database/modality";
import {
  cleanValue,
  normalizeRow,
  parseQuantity,
  slugify,
} from "@/server/imports/exercise-database/normalize";
import { parseRows, type ParsedRow } from "@/server/imports/exercise-database/parser";
import { findDivergentFields } from "@/server/imports/exercise-database/dedupe";

/**
 * Normalization and derivation rules from docs/EXERCISE_IMPORT.md.
 *
 * These are the decisions that silently change what ends up in the library — a
 * difficulty tier collapsing to the wrong bucket, or a sentinel surviving into
 * a filter dropdown, would look like real data rather than a bug.
 */

function row(
  values: Partial<ParsedRow["values"]>,
  extra: Partial<ParsedRow> = {},
): ParsedRow {
  const base = {
    name: "Test Exercise",
    shortDemo: null,
    inDepthExplanation: null,
    difficulty: null,
    // A realistic row names at least a target group and a prime mover; a row
    // with no muscles at all is its own case below.
    targetMuscleGroup: "Chest",
    primeMoverMuscle: "Pectoralis Major",
    secondaryMuscle: null,
    tertiaryMuscle: null,
    primaryEquipment: null,
    primaryItems: null,
    secondaryEquipment: null,
    secondaryItems: null,
    posture: null,
    singleOrDoubleArm: null,
    continuousOrAlternatingArms: null,
    grip: null,
    loadPositionEnding: null,
    continuousOrAlternatingLegs: null,
    footElevation: null,
    combinationExercises: null,
    movementPattern1: null,
    movementPattern2: null,
    movementPattern3: null,
    planeOfMotion1: null,
    planeOfMotion2: null,
    planeOfMotion3: null,
    bodyRegion: null,
    forceType: null,
    mechanics: null,
    laterality: null,
    primaryClassification: null,
  } satisfies ParsedRow["values"];

  return {
    sourceRowNumber: 17,
    values: { ...base, ...values },
    shortDemoUrl: null,
    inDepthExplanationUrl: null,
    raw: {},
    ...extra,
  };
}

describe("cleanValue", () => {
  it("treats the source's Unsorted* marker as absent, not as a category", () => {
    expect(cleanValue("Unsorted*")).toBeNull();
  });

  it("keeps categorical buckets that merely sound like fallbacks", () => {
    // docs/EXERCISE_IMPORT.md is explicit that these are real source values.
    for (const value of ["Other", "No Load", "No Elevation", "No Arms", "No Grip"]) {
      expect(cleanValue(value)).toBe(value);
    }
  });

  it("trims and nulls whitespace-only cells", () => {
    expect(cleanValue("  Front Rack  ")).toBe("Front Rack");
    expect(cleanValue("   ")).toBeNull();
  });
});

describe("slugify", () => {
  it("produces a stable kebab-case identity", () => {
    expect(slugify("Double Kettlebell Seesaw Overhead Press")).toBe(
      "double-kettlebell-seesaw-overhead-press",
    );
  });

  it("collapses punctuation rather than encoding it", () => {
    expect(slugify("Bench Press (Close-Grip) — 45°")).toBe("bench-press-close-grip-45");
  });
});

describe("parseQuantity", () => {
  it("defaults to one item when the count is blank or unusable", () => {
    expect(parseQuantity(null)).toBe(1);
    expect(parseQuantity("")).toBe(1);
    expect(parseQuantity("not a number")).toBe(1);
    expect(parseQuantity("0")).toBe(1);
  });

  it("reads a real count", () => {
    expect(parseQuantity("2")).toBe(2);
  });
});

describe("difficulty collapse", () => {
  const cases: [string, string][] = [
    ["Novice", "beginner"],
    ["Beginner", "beginner"],
    ["Intermediate", "intermediate"],
    ["Advanced", "advanced"],
    ["Expert", "expert"],
    ["Master", "expert"],
    ["Grand Master", "expert"],
    ["Legendary", "expert"],
  ];

  it.each(cases)("maps %s onto the four-value enum as %s", (source, expected) => {
    const normalized = normalizeRow(row({ difficulty: source }), deriveModality);

    expect(normalized.difficulty).toBe(expected);
    expect(normalized.warnings).toHaveLength(0);
  });
});

describe("enum violations", () => {
  it("nulls the field and warns rather than failing the row", () => {
    // Observed in v2.9: a force-type value leaked into the Mechanics column.
    const normalized = normalizeRow(row({ mechanics: "Pull" }), deriveModality);

    expect(normalized.mechanics).toBeNull();
    expect(normalized.name).toBe("Test Exercise");
    expect(normalized.warnings).toEqual([
      expect.objectContaining({ field: "mechanics", value: "Pull" }),
    ]);
  });

  it("does not warn about a blank enum cell", () => {
    const normalized = normalizeRow(row({ mechanics: "   " }), deriveModality);

    expect(normalized.mechanics).toBeNull();
    expect(normalized.warnings.filter((w) => w.field === "mechanics")).toHaveLength(0);
  });
});

describe("planes", () => {
  it("strips the ' Plane' suffix to match the enum", () => {
    const normalized = normalizeRow(
      row({ planeOfMotion1: "Sagittal Plane", planeOfMotion2: "Frontal Plane" }),
      deriveModality,
    );

    expect(normalized.planes).toEqual([
      { plane: "sagittal", rank: 1 },
      { plane: "frontal", rank: 2 },
    ]);
  });

  it("keeps a repeated plane out of the set, since the key is (exercise, plane)", () => {
    const normalized = normalizeRow(
      row({ planeOfMotion1: "Sagittal Plane", planeOfMotion2: "Sagittal Plane" }),
      deriveModality,
    );

    expect(normalized.planes).toEqual([{ plane: "sagittal", rank: 1 }]);
  });
});

describe("equipment", () => {
  it("skips the 'None' secondary-equipment sentinel entirely", () => {
    const normalized = normalizeRow(
      row({ primaryEquipment: "Barbell", secondaryEquipment: "None" }),
      deriveModality,
    );

    expect(normalized.equipment).toEqual([
      { name: "Barbell", role: "primary", quantity: 1 },
    ]);
  });

  it("carries the item count onto the equipment link", () => {
    const normalized = normalizeRow(
      row({
        primaryEquipment: "Dumbbell",
        primaryItems: "2",
        secondaryEquipment: "Bench (Flat)",
        secondaryItems: "1",
      }),
      deriveModality,
    );

    expect(normalized.equipment).toEqual([
      { name: "Dumbbell", role: "primary", quantity: 2 },
      { name: "Bench (Flat)", role: "secondary", quantity: 1 },
    ]);
  });
});

describe("muscles", () => {
  it("warns when a row names no muscles at all", () => {
    const normalized = normalizeRow(
      row({ targetMuscleGroup: null, primeMoverMuscle: null }),
      deriveModality,
    );

    expect(normalized.muscles).toEqual([]);
    expect(normalized.warnings).toEqual([
      expect.objectContaining({ field: "muscles" }),
    ]);
  });

  it("makes the broad group a muscle in its own right and parents the rest to it", () => {
    const normalized = normalizeRow(
      row({
        targetMuscleGroup: "Abdominals",
        primeMoverMuscle: "Rectus Abdominis",
        secondaryMuscle: "Obliques",
      }),
      deriveModality,
    );

    expect(normalized.muscles).toEqual([
      { name: "Abdominals", role: "target", region: null },
      { name: "Rectus Abdominis", role: "primary", region: "Abdominals" },
      { name: "Obliques", role: "secondary", region: "Abdominals" },
    ]);
  });
});

describe("deriveModality", () => {
  it("returns bodyweight only when there is no secondary equipment either", () => {
    expect(
      deriveModality(
        row({ primaryEquipment: "Bodyweight", secondaryEquipment: "None" }),
      ),
    ).toBe("bodyweight");

    expect(
      deriveModality(
        row({ primaryEquipment: "Bodyweight", secondaryEquipment: "Plyo Box" }),
      ),
    ).toBe("strength");
  });

  it("returns isometric for an Isometric Hold in any of the three pattern columns", () => {
    expect(deriveModality(row({ movementPattern3: "Isometric Hold" }))).toBe(
      "isometric",
    );
  });

  it("prefers bodyweight over isometric, matching the documented rule order", () => {
    expect(
      deriveModality(
        row({
          primaryEquipment: "Bodyweight",
          secondaryEquipment: "None",
          movementPattern1: "Isometric Hold",
        }),
      ),
    ).toBe("bodyweight");
  });

  it("makes a listed hold isometric even when its equipment says bodyweight", () => {
    expect(
      deriveModality(
        row({
          name: "Bodyweight Forearm Plank",
          primaryEquipment: "Bodyweight",
          secondaryEquipment: "None",
          movementPattern1: "Anti-Extension",
        }),
      ),
    ).toBe("isometric");
  });

  it("makes a listed hold isometric even when secondary equipment says strength", () => {
    expect(
      deriveModality(
        row({
          name: "Bodyweight Copenhagen Plank",
          primaryEquipment: "Bodyweight",
          secondaryEquipment: "Bench (Flat)",
          movementPattern1: "Hip Adduction",
        }),
      ),
    ).toBe("isometric");
    expect(
      deriveModality(
        row({
          name: "Single Arm Kettlebell Copenhagen Plank",
          primaryEquipment: "Kettlebell",
          secondaryEquipment: "Bench (Flat)",
        }),
      ),
    ).toBe("isometric");
  });

  it("keeps an unlisted bodyweight row tagged Isometric Hold in reps", () => {
    expect(
      deriveModality(
        row({
          name: "Bodyweight Hollow Body Rock",
          primaryEquipment: "Bodyweight",
          secondaryEquipment: "None",
          movementPattern1: "Isometric Hold",
        }),
      ),
    ).toBe("bodyweight");
  });

  it("keeps an unlisted plank-named strength row in reps", () => {
    expect(
      deriveModality(
        row({
          name: "Slider Plank Jack",
          primaryEquipment: "Slider",
          secondaryEquipment: "None",
          movementPattern1: "Anti-Extension",
        }),
      ),
    ).toBe("strength");
  });

  it("never invents a cardio, timed, or distance modality from this source", () => {
    // The workbook has no cardio equipment and no duration column, so those
    // modalities cannot be derived — only user-created exercises produce them.
    const modality = deriveModality(
      row({ primaryEquipment: "Treadmill", movementPattern1: "Gait" }),
    );

    expect(modality).toBe("strength");
  });
});

describe("findDivergentFields", () => {
  it("names the exact source columns two same-named rows disagree on", () => {
    const first = row(
      {},
      { raw: { Exercise: "Row", Mechanics: "Compound", "Force Type": "Push" } },
    );
    const second = row(
      {},
      { raw: { Exercise: "Row", Mechanics: "Isolation", "Force Type": "Push" } },
    );

    expect(findDivergentFields(first, second)).toEqual(["Mechanics"]);
  });

  it("reports nothing for a byte-identical repeat", () => {
    const raw = { Exercise: "Row", Mechanics: "Compound" };

    expect(findDivergentFields(row({}, { raw }), row({}, { raw }))).toEqual([]);
  });
});

describe("parseRows terminator", () => {
  it("stops at the first row with neither a name nor primary equipment", () => {
    // Build the minimal sheet shape by hand so the rule is tested directly.
    const sheet = {
      "!ref": "A1:AF20",
      B16: { t: "s", v: "Exercise" },
      B17: { t: "s", v: "Kept" },
      J17: { t: "s", v: "Barbell" },
      N18: { t: "s", v: "orphan junk" },
      B19: { t: "s", v: "After terminator" },
      J19: { t: "s", v: "Barbell" },
    };

    const result = parseRows(sheet);

    expect(result.rows).toHaveLength(1);
    expect(result.rows[0]?.values.name).toBe("Kept");
  });
});
