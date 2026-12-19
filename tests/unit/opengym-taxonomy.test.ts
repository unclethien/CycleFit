import { describe, expect, it } from "vitest";

import {
  isLiftable,
  mapBundle,
  NEW_COMMERCIAL_SLUGS,
  presetsAfterSwap,
  reachByPreset,
  readBundle,
} from "../../scripts/catalog/opengym-coverage";
import { MUSCLE_REGIONS } from "@/domain/muscles/body-regions";
import { TEMPLATE_PATTERN_SLUGS } from "@/domain/planning/pattern-slugs";
import {
  SECONDARY_MUSCLES,
  TARGET_MUSCLES,
  type BundleEntry,
} from "@/server/imports/opengym/bundle-schema";
import {
  CARDIO_EQUIPMENT,
  EQUIPMENT_VOCABULARY,
  equipmentOverridesSchema,
  joinInstructions,
  LOADED_EQUIPMENT,
  mapAssisted,
  mapEquipment,
  mapModality,
  MUSCLE_VOCABULARY,
  OPENGYM_SOURCE,
  OVERRIDES,
  PATTERN_VOCABULARY,
  SECONDARY_MAP,
  slugify,
  TARGET_MAP,
  titleCase,
  toCatalogRow,
  type CatalogRowSpec,
} from "@/server/imports/opengym/taxonomy";

/**
 * The bundle-to-catalog mapping, checked over every committed entry with no
 * network and no database: each row must be complete enough for the planner's
 * join, and every pattern the template plans around must stay reachable on
 * the onboarding presets once the catalog is swapped.
 */
const bundle = readBundle();
const mapped = mapBundle(bundle);
const rowById = new Map(mapped.map(({ id, row }) => [id, row]));
const entryById = new Map(bundle.entries.map((entry) => [entry.id, entry]));

function rowFor(id: string): CatalogRowSpec {
  const row = rowById.get(id);
  if (!row) throw new Error(`No bundle entry ${id}`);
  return row;
}

function entryFor(id: string): BundleEntry {
  const entry = entryById.get(id);
  if (!entry) throw new Error(`No bundle entry ${id}`);
  return entry;
}

describe("every bundle entry maps to a complete catalog row", () => {
  it("maps the whole bundle", () => {
    expect(mapped).toHaveLength(bundle.count);
  });

  it("names known equipment, primary first", () => {
    for (const { id, row } of mapped) {
      expect(row.equipment[0]?.role, id).toBe("primary");
      expect(
        row.equipment.filter((item) => item.role === "primary"),
        id,
      ).toHaveLength(1);
      for (const item of row.equipment) {
        expect(EQUIPMENT_VOCABULARY[item.slug].name, id).toBe(item.name);
      }
      expect(new Set(row.equipment.map((item) => item.slug)).size, id).toBe(
        row.equipment.length,
      );
    }
  });

  it("files one broad group as target, at most one primary, each muscle once", () => {
    for (const { id, row } of mapped) {
      const targets = row.muscles.filter((muscle) => muscle.role === "target");
      expect(targets, id).toHaveLength(1);
      expect(MUSCLE_VOCABULARY[targets[0]!.slug].parent, id).toBeNull();
      expect(
        row.muscles.filter((muscle) => muscle.role === "primary").length,
        id,
      ).toBeLessThanOrEqual(1);
      expect(new Set(row.muscles.map((muscle) => muscle.slug)).size, id).toBe(
        row.muscles.length,
      );
    }
  });

  it("uses only muscles the body map places in a region", () => {
    for (const { id, row } of mapped) {
      for (const muscle of row.muscles) {
        expect(muscle.slug in MUSCLE_REGIONS, `${id} ${muscle.slug}`).toBe(true);
        expect(MUSCLE_VOCABULARY[muscle.slug].name).toBe(muscle.name);
      }
    }
  });

  it("gives every row a rank-1 pattern from the vocabulary, and rank 2 only once", () => {
    for (const { id, row } of mapped) {
      expect(row.patterns[0]?.rank, id).toBe(1);
      expect(row.patterns.length, id).toBeLessThanOrEqual(2);
      if (row.patterns[1]) {
        expect(row.patterns[1].rank, id).toBe(2);
        expect(row.patterns[1].slug, id).not.toBe(row.patterns[0]?.slug);
      }
      for (const pattern of row.patterns) {
        expect(PATTERN_VOCABULARY[pattern.slug], id).toBe(pattern.name);
      }
    }
  });

  it("never leaves difficulty, category, region, name or slug empty", () => {
    for (const { id, row } of mapped) {
      expect(["beginner", "intermediate", "advanced"], id).toContain(row.difficulty);
      expect(row.category, id).not.toBe("");
      expect(["Upper Body", "Lower Body", "Core", "Full Body"], id).toContain(
        row.bodyRegion,
      );
      expect(row.name, id).not.toBe("");
      expect(row.slugStem, id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    }
  });

  it("logs cardio machines as cardio and never calls cardio assisted", () => {
    for (const { id, row } of mapped) {
      const primary = row.equipment[0]!.slug;
      if (CARDIO_EQUIPMENT.has(primary)) expect(row.modality, id).toBe("cardio");
      if (row.modality === "cardio")
        expect(row.patterns[0]?.slug, id).toBe("locomotion");
      if (row.assisted) expect(["strength", "bodyweight"], id).toContain(row.modality);
    }
  });

  it("never rates an Olympic lift or loaded jumping work as beginner", () => {
    for (const entry of bundle.entries) {
      const row = rowFor(entry.id);
      const loaded = LOADED_EQUIPMENT.has(row.equipment[0]!.slug);
      if (
        entry.category === "olympic" ||
        (entry.category === "plyometrics" && loaded)
      ) {
        expect(row.difficulty, `${entry.id} ${entry.name}`).not.toBe("beginner");
      }
    }
  });

  it("carries provenance for every row", () => {
    for (const entry of bundle.entries) {
      const { provenance } = rowFor(entry.id);
      expect(provenance.sourceName).toBe(OPENGYM_SOURCE.name);
      expect(provenance.sourceVersion).toBe(bundle.commit);
      expect(provenance.externalSourceId).toBe(entry.id);
      if (entry.textSource === "exercisedb") {
        expect(provenance.license).toMatch(/^MIT /);
        expect(provenance.license).toContain("AGPL-3.0");
        expect(provenance.attribution).toContain("ExerciseDB");
      } else {
        expect(provenance.license).toBe("AGPL-3.0");
        expect(provenance.attribution).toBe("openGym");
      }
    }
  });
});

describe("the upstream vocabulary has a reviewed mapping", () => {
  it("maps every upstream target muscle", () => {
    const mappedTargets = new Set([
      ...Object.keys(TARGET_MAP),
      "cardiovascular system",
    ]);
    expect([...mappedTargets].sort()).toEqual([...TARGET_MUSCLES].sort());
  });

  it("maps or deliberately drops every upstream secondary muscle", () => {
    expect(Object.keys(SECONDARY_MAP).sort()).toEqual([...SECONDARY_MUSCLES].sort());
    const dropped = Object.entries(SECONDARY_MAP)
      .filter(([, slug]) => slug === null)
      .map(([name]) => name)
      .sort();
    expect(dropped).toEqual(["feet", "hands", "sternocleidomastoid"]);
  });
});

describe("the reviewed overrides", () => {
  it("name only entries that exist", () => {
    for (const file of Object.values(OVERRIDES)) {
      for (const id of Object.keys(file)) {
        expect(entryById.has(id), id).toBe(true);
      }
    }
  });

  it("place every machine upstream files as cardio on its real machine", () => {
    for (const entry of bundle.entries) {
      if (entry.machineKind !== "cardio") continue;
      expect(OVERRIDES.equipment[entry.id], `${entry.id} ${entry.name}`).toBeDefined();
      expect(CARDIO_EQUIPMENT.has(mapEquipment(entry).primary)).toBe(true);
    }
  });

  it("reject an equipment slug the catalog does not have", () => {
    expect(
      equipmentOverridesSchema.safeParse({
        "0001": { primary: "hovercraft", note: "x" },
      }).success,
    ).toBe(false);
    expect(
      equipmentOverridesSchema.safeParse({ "0001": { primary: "machine" } }).success,
    ).toBe(false);
  });
});

describe("planned patterns stay reachable on the onboarding presets", () => {
  const reach = reachByPreset(mapped, presetsAfterSwap());

  it("adds the new machines to the commercial preset only", () => {
    const presets = presetsAfterSwap();
    for (const preset of presets) {
      for (const slug of NEW_COMMERCIAL_SLUGS) {
        expect(preset.slugs.has(slug), `${preset.id} ${slug}`).toBe(
          preset.id === "commercial",
        );
      }
    }
  });

  it.each(Object.keys(TEMPLATE_PATTERN_SLUGS))(
    "%s has 10 commercial-gym and 5 home-gym rank-1 entries",
    (slug) => {
      expect(reach.get("commercial")?.get(slug)?.all).toBeGreaterThanOrEqual(10);
      expect(reach.get("home")?.get(slug)?.all).toBeGreaterThanOrEqual(5);
    },
  );

  it("counts only rows the template can put in a lifting slot", () => {
    expect(isLiftable(rowFor("0685"))).toBe(false);
    expect(isLiftable(rowFor("0025"))).toBe(true);
  });
});

describe("spot checks", () => {
  it("files the barbell bench press as a horizontal push on a flat bench", () => {
    const row = rowFor("0025");
    expect(row.name).toBe("Barbell Bench Press");
    expect(row.slugStem).toBe("barbell-bench-press");
    expect(row.equipment.map((item) => item.slug)).toEqual(["barbell", "bench-flat"]);
    expect(row.patterns.map((pattern) => pattern.slug)).toEqual(["horizontal-push"]);
    expect(row.muscles.slice(0, 2)).toEqual([
      { slug: "chest", name: "Chest", role: "target" },
      { slug: "pectoralis-major", name: "Pectoralis Major", role: "primary" },
    ]);
    expect(row.modality).toBe("strength");
    expect(row.difficulty).toBe("intermediate");
    expect(row.mechanics).toBe("compound");
    expect(row.bodyRegion).toBe("Upper Body");
  });

  it("files Romanian deadlifts as hip hinges on the hamstrings", () => {
    for (const id of ["0085", "1459"]) {
      const row = rowFor(id);
      expect(row.patterns[0]?.slug).toBe("hip-hinge");
      expect(row.muscles[0]).toEqual({
        slug: "hamstrings",
        name: "Hamstrings",
        role: "target",
      });
    }
  });

  it("files a leg curl under knee flexion as isolation work", () => {
    const row = rowFor("0586");
    expect(row.patterns[0]?.slug).toBe("knee-flexion");
    expect(row.equipment[0]?.slug).toBe("machine");
    expect(row.mechanics).toBe("isolation");
  });

  it("times a plank as core work", () => {
    const row = rowFor("0463");
    expect(row.modality).toBe("isometric");
    expect(row.patterns[0]?.slug).toBe("anti-extension");
    expect(row.bodyRegion).toBe("Core");
  });

  it("logs running and skipping as cardio on the body or a rope", () => {
    expect(rowFor("0685")).toMatchObject({
      modality: "cardio",
      equipment: [{ slug: "bodyweight" }],
    });
    expect(rowFor("2612")).toMatchObject({
      modality: "cardio",
      equipment: [{ slug: "jump-rope" }],
    });
  });

  it("puts the treadmill walk upstream files as a leverage machine on the treadmill", () => {
    expect(rowFor("3666")).toMatchObject({
      modality: "cardio",
      equipment: [{ slug: "treadmill" }],
    });
  });

  it("counts burpees as body-weight reps, as reviewed", () => {
    expect(rowFor("1160").modality).toBe("bodyweight");
  });

  it("files the assisted pull-up machine as an assisted machine pull", () => {
    const row = rowFor("0017");
    expect(row.equipment[0]?.slug).toBe("machine");
    expect(row.assisted).toBe(true);
    expect(row.patterns[0]?.slug).toBe("vertical-pull");
  });
});

describe("assisted", () => {
  const base = entryFor("0025");
  const entry = (name: string, equipment: BundleEntry["equipment"]): BundleEntry => ({
    ...base,
    name,
    equipment,
    machineKind: undefined,
    assisted: undefined,
    hold: undefined,
  });
  const assisted = (name: string, equipment: BundleEntry["equipment"]): boolean => {
    const item = entry(name, equipment);
    const primary = mapEquipment(item).primary;
    return mapAssisted(item, primary, mapModality(item, primary));
  };

  it("flags band- and machine-assisted names on band, body or machine work", () => {
    expect(assisted("superband assisted bar pull up", "band")).toBe(true);
    expect(assisted("band assisted pull-up", "band")).toBe(true);
    expect(assisted("machine assisted dip", "leverage machine")).toBe(true);
    expect(assisted("band assisted nordic hamstring curl", "body weight")).toBe(true);
  });

  it("leaves hand-, wall-, box- and plate-assisted moves alone", () => {
    for (const name of [
      "hand assisted pistol squat",
      "wall assisted hip airplane",
      "plate assisted hip airplane",
      "box assisted pull up",
    ]) {
      expect(assisted(name, "body weight"), name).toBe(false);
    }
  });

  it("needs the whole word, not a name that merely ends in band", () => {
    expect(assisted("resistance wristband assisted curl", "band")).toBe(false);
  });

  it("never turns a loaded bar into help", () => {
    expect(assisted("band assisted bench press", "barbell")).toBe(false);
  });

  it("never flags a hold", () => {
    const hold = { ...entry("band assisted plank", "band"), hold: true as const };
    const primary = mapEquipment(hold).primary;
    expect(mapAssisted(hold, primary, mapModality(hold, primary))).toBe(false);
  });

  it("trusts upstream's flag", () => {
    const flagged = {
      ...entry("partner pull-up", "assisted"),
      assisted: true as const,
    };
    expect(mapAssisted(flagged, "bodyweight", "bodyweight")).toBe(true);
  });
});

describe("names and text", () => {
  it.each([
    ["barbell bench press", "Barbell Bench Press"],
    ["ez barbell curl", "EZ Barbell Curl"],
    ["jm press", "JM Press"],
    ["t-bar row", "T-Bar Row"],
    ["push up to side plank", "Push Up to Side Plank"],
    ["kettlebell sumo squat v. 2", "Kettlebell Sumo Squat v. 2"],
    ["cable pallof press (with rope)", "Cable Pallof Press (With Rope)"],
    ["dumbbell incline y-raise", "Dumbbell Incline Y-Raise"],
    ["a frame", "A Frame"],
  ])("title-cases %s", (raw, expected) => {
    expect(titleCase(raw)).toBe(expected);
  });

  it("slugs a name the way the workbook import did", () => {
    expect(slugify("Cable Pallof Press (With Rope)")).toBe(
      "cable-pallof-press-with-rope",
    );
    expect(slugify("Dumbbell Café Curl")).toBe("dumbbell-cafe-curl");
  });

  it("numbers upstream steps into one field", () => {
    expect(joinInstructions(["Stand tall.", "Press up."])).toBe(
      "1. Stand tall.\n2. Press up.",
    );
    expect(joinInstructions([])).toBeNull();
  });

  it("names the seated and the standing Arnold press apart", () => {
    expect(rowFor("2137").name).toBe("Dumbbell Seated Arnold Press");
    expect(rowFor("2137").slugStem).toBe("dumbbell-seated-arnold-press");
    expect(rowFor("4108").name).toBe("Dumbbell Standing Arnold Press");
  });

  it("keeps a renamed entry unique among the bundle's names", () => {
    const names = mapped.map(({ row }) => row.slugStem);
    for (const id of Object.keys(OVERRIDES.names)) {
      const stem = rowFor(id).slugStem;
      expect(
        names.filter((name) => name === stem),
        id,
      ).toHaveLength(1);
    }
  });

  it("keeps the bundle's description and numbers its instructions", () => {
    const entry = entryFor("0025");
    const row = toCatalogRow(entry, bundle.commit);
    expect(row.description).toBe(entry.description === "" ? null : entry.description);
    expect(row.instructions?.split("\n")).toHaveLength(entry.instructions.length);
    expect(row.instructions?.startsWith("1. ")).toBe(true);
  });
});
