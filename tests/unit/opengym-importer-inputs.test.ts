import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { BUILT_IN_CARDIO_SLUGS } from "@/domain/planning/cardio-block";
import { adoptionMapSchema } from "@/server/imports/opengym/adoption-map";
import {
  BUILTIN_DUPLICATES,
  DEFAULT_ADOPTION_MAP_PATH,
  loadAdoptionMap,
  loadBundle,
  OpenGymImportError,
} from "@/server/imports/opengym/importer";
import { toCatalogRow } from "@/server/imports/opengym/taxonomy";

/**
 * The reviewed files the catalog import reads besides the bundle: the list of
 * entries that repeat a built-in cardio session, and the adoption map's shape.
 */

const bundle = loadBundle();
const rows = new Map(
  bundle.entries.map((entry) => [entry.id, toCatalogRow(entry, bundle.commit)]),
);

describe("the built-in duplicates list", () => {
  it("names only bundle entries, each against a built-in cardio row", () => {
    const builtIns = new Set<string>(BUILT_IN_CARDIO_SLUGS);

    for (const [id, duplicate] of Object.entries(BUILTIN_DUPLICATES)) {
      expect(rows.has(id), id).toBe(true);
      expect(builtIns.has(duplicate.builtIn), duplicate.builtIn).toBe(true);
    }
  });

  it("lists only cardio entries", () => {
    for (const id of Object.keys(BUILTIN_DUPLICATES)) {
      expect(rows.get(id)?.modality, id).toBe("cardio");
    }
  });

  it("covers the steady machine sessions the built-ins already offer", () => {
    // A steady stationary bike, rower, elliptical and treadmill session each
    // has a built-in row; a stepmill and a SkiErg have none, so they stay.
    const repeated = new Set(Object.values(BUILTIN_DUPLICATES).map((d) => d.builtIn));
    for (const slug of [
      "stationary-bike",
      "rowing-machine",
      "elliptical",
      "treadmill-walk-run",
      "arm-ergometer",
    ]) {
      expect(repeated.has(slug), slug).toBe(true);
    }

    const stepmillOrSkiErg = [...rows]
      .filter(([, row]) =>
        ["stepmill", "ski-erg"].includes(row.equipment[0]?.slug ?? ""),
      )
      .map(([id]) => id);
    expect(stepmillOrSkiErg.length).toBeGreaterThan(0);
    for (const id of stepmillOrSkiErg)
      expect(BUILTIN_DUPLICATES[id], id).toBeUndefined();
  });

  it("leaves no imported row a slug stem that a built-in holds", () => {
    const builtIns = new Set<string>(BUILT_IN_CARDIO_SLUGS);
    const clashes = [...rows.values()]
      .filter((row) => builtIns.has(row.slugStem))
      .map((row) => row.slugStem);

    // A clash would still be suffixed by the importer; none today means the
    // built-in slugs read only as the built-in rows in every log and plan.
    expect(clashes).toEqual([]);
  });
});

describe("the adoption map", () => {
  it("parses the committed file", () => {
    expect(() => loadAdoptionMap(DEFAULT_ADOPTION_MAP_PATH)).not.toThrow();
    expect(
      adoptionMapSchema.safeParse(
        JSON.parse(readFileSync(DEFAULT_ADOPTION_MAP_PATH, "utf8")),
      ).success,
    ).toBe(true);
  });

  it("accepts each outcome, with an optional review note", () => {
    expect(
      adoptionMapSchema.safeParse({
        "barbell-back-squat": { openGymId: "0043", note: "Same lift." },
        "clubbell-swing": { keep: "retire" },
        "sandbag-carry": { keep: "legacy" },
      }).success,
    ).toBe(true);
  });

  it("refuses two rows adopting one entry", () => {
    const parsed = adoptionMapSchema.safeParse({
      "barbell-back-squat": { openGymId: "0043" },
      "back-squat": { openGymId: "0043" },
    });

    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]?.message).toContain("already adopted");
  });

  it.each([
    ["a slug with capitals", { "Back-Squat": { keep: "legacy" } }],
    ["an unknown outcome", { "back-squat": { keep: "delete" } }],
    ["both outcomes at once", { "back-squat": { openGymId: "0043", keep: "legacy" } }],
    ["an id that is not upstream's", { "back-squat": { openGymId: "abc" } }],
  ])("refuses %s", (_case, map) => {
    expect(adoptionMapSchema.safeParse(map).success).toBe(false);
  });

  it("names the file when it cannot be read", () => {
    expect(() => loadAdoptionMap("/nonexistent/adoption-map.json")).toThrow(
      OpenGymImportError,
    );
  });
});
