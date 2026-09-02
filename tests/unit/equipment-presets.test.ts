import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  bucketsOf,
  EQUIPMENT_CATEGORIES,
  EQUIPMENT_PRESETS,
  groupByBucket,
  selectPreset,
  toBucket,
  type EquipmentCatalogItem,
} from "@/lib/onboarding/equipment-presets";

/**
 * The bucket contract, checked without a database.
 *
 * The test databases never see the curation migration — fixtures insert their
 * own equipment — so nothing but this test stops the SQL literals and the
 * browser-side bucket list drifting apart. A bucket the SQL writes but the code
 * does not know would land every one of its rows under "Other".
 */

const MIGRATION = readFileSync("drizzle/0010_categorise-equipment.sql", "utf8");

const CATALOG: EquipmentCatalogItem[] = [
  { slug: "dumbbell", name: "Dumbbell", category: "commercial-gym" },
  { slug: "barbell", name: "Barbell", category: "commercial-gym" },
  { slug: "resistance-band", name: "Resistance Band", category: "home-basic" },
  { slug: "sled", name: "Sled", category: "specialty" },
  { slug: "bodyweight", name: "Bodyweight", category: "bodyweight" },
  { slug: "mystery-widget", name: "Mystery Widget", category: null },
];

function presetById(id: (typeof EQUIPMENT_PRESETS)[number]["id"]) {
  const preset = EQUIPMENT_PRESETS.find((entry) => entry.id === id);
  if (!preset) throw new Error(`no preset ${id}`);
  return preset;
}

describe("curation migration pinned against the bucket list", () => {
  it("writes every known bucket exactly once and nothing else", () => {
    const written = [...MIGRATION.matchAll(/SET "category" = '([^']+)'/g)].map(
      (match) => match[1],
    );

    expect([...written].sort()).toEqual([...EQUIPMENT_CATEGORIES].sort());
  });

  it("assigns the counts the accepted design settled on", () => {
    const counts = new Map<string, number>();

    for (const statement of MIGRATION.split("--> statement-breakpoint")) {
      const bucket = /SET "category" = '([^']+)'/.exec(statement)?.[1];
      const slugs = statement.match(/'[a-z-]+'/g) ?? [];
      // The first quoted literal in each statement is the bucket itself.
      if (bucket) counts.set(bucket, slugs.length - 1);
    }

    expect(Object.fromEntries(counts)).toEqual({
      "commercial-gym": 14,
      "home-basic": 9,
      specialty: 15,
      bodyweight: 1,
    });
  });
});

describe("presets", () => {
  it("are unions of buckets that both include bodyweight", () => {
    expect(presetById("commercial").buckets).toEqual(["commercial-gym", "bodyweight"]);
    expect(presetById("home").buckets).toEqual(["home-basic", "bodyweight"]);
  });

  it("read as a reset, since pressing one replaces the selection", () => {
    for (const preset of EQUIPMENT_PRESETS) {
      expect(preset.action.startsWith("Start from")).toBe(true);
    }
  });

  it("select every slug in their buckets, sorted", () => {
    expect(selectPreset(presetById("commercial"), CATALOG)).toEqual([
      "barbell",
      "bodyweight",
      "dumbbell",
    ]);
    expect(selectPreset(presetById("home"), CATALOG)).toEqual([
      "bodyweight",
      "resistance-band",
    ]);
  });

  it("include uncategorised rows only under Everything", () => {
    expect(selectPreset(presetById("everything"), CATALOG)).toContain("mystery-widget");
    expect(selectPreset(presetById("commercial"), CATALOG)).not.toContain(
      "mystery-widget",
    );
  });
});

describe("buckets", () => {
  it("treat an unknown category as uncategorised rather than hiding the row", () => {
    expect(toBucket("commercial-gym")).toBe("commercial-gym");
    expect(toBucket(null)).toBeNull();
    expect(toBucket("comercial-gym")).toBeNull();
  });

  it("group in curated order with Other last and skip empty buckets", () => {
    const groups = groupByBucket(CATALOG);

    expect([...groups.keys()]).toEqual([
      "commercial-gym",
      "home-basic",
      "specialty",
      "bodyweight",
      null,
    ]);
    expect(groups.get("commercial-gym")?.map((item) => item.slug)).toEqual([
      "dumbbell",
      "barbell",
    ]);

    const withoutOther = groupByBucket(
      CATALOG.filter((item) => item.category !== null),
    );
    expect(withoutOther.has(null)).toBe(false);
  });

  it("are found from the slugs they hold, for reopening saved answers", () => {
    expect([...bucketsOf(CATALOG, ["sled", "mystery-widget"])]).toEqual([
      "specialty",
      null,
    ]);
    expect(bucketsOf(CATALOG, []).size).toBe(0);
  });
});
