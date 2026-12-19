import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  assertCataloguePath,
  bundleFromCheckout,
  OUTPUT_PATH,
} from "../../scripts/catalog/build-opengym-bundle";
import {
  BUNDLE_CATEGORIES,
  BUNDLE_EQUIPMENT,
  bundleEntrySchema,
  bundleSchema,
  isKeptUpstreamEntry,
  OPENGYM_PINNED_COMMIT,
  OPENGYM_REPOSITORY,
} from "@/server/imports/opengym/bundle-schema";

/**
 * The committed catalogue bundle, checked with no network: the file the image
 * ships is the one the importer reads, so it has to be whole, pinned and inside
 * the schema's caps on its own.
 */
const raw: unknown = JSON.parse(readFileSync(OUTPUT_PATH, "utf8"));

describe("committed catalogue bundle", () => {
  const bundle = bundleSchema.parse(raw);

  it("names the pinned upstream commit and the approved filter", () => {
    expect(bundle.source).toBe(OPENGYM_REPOSITORY);
    expect(bundle.commit).toBe(OPENGYM_PINNED_COMMIT);
    expect(bundle.filter).toEqual({
      equipment: [...BUNDLE_EQUIPMENT],
      categories: [...BUNDLE_CATEGORIES],
    });
  });

  it("holds exactly the number of entries its header counts", () => {
    expect(bundle.entries.length).toBe(bundle.count);
    // The filtered set the owner approved; a change here means upstream moved
    // or the filter did, and either needs a look before it ships.
    expect(bundle.count).toBe(4389);
  });

  it("holds no female-variant pointer and no field outside the kept list", () => {
    const entries = (raw as { entries: Record<string, unknown>[] }).entries;

    expect(entries.filter((entry) => "variantOf" in entry)).toEqual([]);
    expect(entries.filter((entry) => "femaleVariant" in entry)).toEqual([]);
    expect(entries.filter((entry) => "muscleMap" in entry)).toEqual([]);
  });

  it("is sorted by numeric id with no repeats", () => {
    const ids = bundle.entries.map((entry) => Number(entry.id));

    expect(ids).toEqual([...ids].sort((a, b) => a - b));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("keeps only approved equipment and categories", () => {
    for (const entry of bundle.entries) {
      expect(BUNDLE_EQUIPMENT).toContain(entry.equipment);
      expect(BUNDLE_CATEGORIES).toContain(entry.category);
    }
  });
});

describe("bundle entry schema", () => {
  const valid = {
    id: "0025",
    name: "barbell bench press",
    bodyPart: "chest",
    equipment: "barbell",
    target: "pectorals",
    secondaryMuscles: ["triceps"],
    category: "strength",
    description: "The classic flat-bench press.",
    instructions: ["Lie on a flat bench.", "Press the bar up."],
    textSource: "exercisedb",
  };

  it("accepts a well-formed entry", () => {
    expect(bundleEntrySchema.safeParse(valid).success).toBe(true);
  });

  it("refuses over-long text, control characters and unknown fields", () => {
    for (const bad of [
      { ...valid, description: "x".repeat(601) },
      { ...valid, name: "x".repeat(121) },
      { ...valid, instructions: ["Step\u0007 one"] },
      { ...valid, name: " barbell bench press" },
      { ...valid, name: "Barbell Bench Press" },
      { ...valid, femaleVariant: "2476" },
      { ...valid, equipment: "clubbell" },
      { ...valid, category: "yoga" },
    ]) {
      expect(bundleEntrySchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe("upstream filter", () => {
  it("drops pointers and entries outside the equipment or category filter", () => {
    expect(isKeptUpstreamEntry({ equipment: "barbell", category: "strength" })).toBe(
      true,
    );
    expect(isKeptUpstreamEntry({ id: "2476", variantOf: "0001" })).toBe(false);
    expect(isKeptUpstreamEntry({ equipment: "clubbell", category: "strength" })).toBe(
      false,
    );
    expect(isKeptUpstreamEntry({ equipment: "barbell", category: "yoga" })).toBe(false);
    expect(isKeptUpstreamEntry(null)).toBe(false);
  });
});

describe("media guard", () => {
  it("refuses any path under the upstream media folder", () => {
    for (const path of [
      "catalogue/media",
      "catalogue/media/still/0001.webp",
      "catalogue/media/clip/0001.mp4",
      "catalogue/exercises/../media/still/0001.webp",
      "catalogue\\media\\still\\0001.webp",
    ]) {
      expect(() => assertCataloguePath(path)).toThrow(/media/);
    }
  });

  it("refuses anything outside the exercises folder", () => {
    for (const path of ["README.md", "../secrets", "catalogue/i18n/de.json"]) {
      expect(() => assertCataloguePath(path)).toThrow(/outside/);
    }
  });

  it("allows an exercise file", () => {
    expect(assertCataloguePath("catalogue/exercises/0001.json")).toBe(
      "catalogue/exercises/0001.json",
    );
  });
});

describe("bundle from a checkout", () => {
  let root: string | null = null;

  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true });
    root = null;
  });

  it("keeps filtered entries with only the kept fields, sorted by id", () => {
    root = mkdtempSync(join(tmpdir(), "opengym-bundle-test-"));
    const dir = join(root, "catalogue", "exercises");
    mkdirSync(dir, { recursive: true });

    const entry = (id: string, extra: Record<string, unknown> = {}) => ({
      id,
      name: `exercise ${id}`,
      bodyPart: "chest",
      equipment: "dumbbell",
      target: "pectorals",
      secondaryMuscles: [],
      category: "strength",
      description: "A press.",
      instructions: ["Press.", "Lower."],
      ...extra,
    });

    writeFileSync(
      join(dir, "10001.json"),
      JSON.stringify(entry("10001", { muscleMap: {} })),
    );
    writeFileSync(join(dir, "0002.json"), JSON.stringify(entry("0002")));
    writeFileSync(
      join(dir, "0003.json"),
      JSON.stringify(entry("0003", { equipment: "clubbell" })),
    );
    writeFileSync(
      join(dir, "0004.json"),
      JSON.stringify({ id: "0004", variantOf: "0002" }),
    );
    writeFileSync(join(dir, "notes.txt"), "not an entry");

    const bundle = bundleFromCheckout(root, OPENGYM_PINNED_COMMIT);

    expect(bundle.count).toBe(2);
    expect(bundle.entries.map((kept) => kept.id)).toEqual(["0002", "10001"]);
    expect(bundle.entries[1]).not.toHaveProperty("muscleMap");
  });
});
