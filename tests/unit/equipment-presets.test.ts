import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  allSlugs,
  countByBucket,
  EQUIPMENT_CATEGORIES,
  GYM_TYPES,
  groupByBucket,
  gymTypeSelection,
  matchesGymType,
  toBucket,
  type EquipmentCatalogItem,
  type GymTypeId,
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

/**
 * The equipment that arrived after the curation pass with its category written
 * on the insert, `(id, 'Name', 'slug', 'category')`: the cardio machines, then
 * the machines, the Smith machine, the stepmill and the SkiErg.
 */
const INSERTED_EQUIPMENT = [
  "drizzle/0025_cardio-catalog-and-profile-toggle.sql",
  "drizzle/0026_low-impact-cardio-catalog.sql",
  "drizzle/0038_opengym-equipment-and-instructions.sql",
]
  .flatMap((file) => [
    ...readFileSync(file, "utf8").matchAll(
      /\(gen_random_uuid\(\), '[^']+', '([a-z-]+)', '([a-z-]+)'\)/g,
    ),
  ])
  .map((match) => ({ slug: match[1] as string, category: match[2] as string }));

const CATALOG: EquipmentCatalogItem[] = [
  { slug: "dumbbell", name: "Dumbbell", category: "commercial-gym" },
  { slug: "barbell", name: "Barbell", category: "commercial-gym" },
  { slug: "resistance-band", name: "Resistance Band", category: "home-basic" },
  { slug: "sled", name: "Sled", category: "specialty" },
  { slug: "bodyweight", name: "Bodyweight", category: "bodyweight" },
  { slug: "mystery-widget", name: "Mystery Widget", category: null },
];

function gymType(id: GymTypeId) {
  const type = GYM_TYPES.find((entry) => entry.id === id);
  if (!type) throw new Error(`no gym type ${id}`);
  return type;
}

/**
 * Every slug the migrations write: the 39 rows the curation pass categorised
 * and the 10 inserted after it with their category.
 *
 * Per statement, because the first quoted literal is the bucket and the rest
 * are slugs — and `bodyweight` is both, so filtering the bucket names out of
 * one flat match would delete the one slug every gym type has.
 */
const REAL_SLUGS = new Set([
  ...MIGRATION.split("--> statement-breakpoint").flatMap((statement) =>
    (statement.match(/'[a-z-]+'/g) ?? []).slice(1).map((quoted) => quoted.slice(1, -1)),
  ),
  ...INSERTED_EQUIPMENT.map((item) => item.slug),
]);

describe("curation migration pinned against the bucket list", () => {
  it("writes every known bucket exactly once and nothing else", () => {
    const written = [...MIGRATION.matchAll(/SET "category" = '([^']+)'/g)].map(
      (match) => match[1],
    );

    expect([...written].sort()).toEqual([...EQUIPMENT_CATEGORIES].sort());
  });

  it("files the equipment inserted later under a bucket the picker knows", () => {
    expect(INSERTED_EQUIPMENT.map((item) => item.slug)).toEqual([
      "treadmill",
      "stationary-bike",
      "rowing-machine",
      "bodyweight",
      "elliptical",
      "arm-ergometer",
      "machine",
      "smith-machine",
      "stepmill",
      "ski-erg",
      "jump-rope",
    ]);
    for (const item of INSERTED_EQUIPMENT) {
      expect(EQUIPMENT_CATEGORIES as readonly string[]).toContain(item.category);
    }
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

describe("gym types", () => {
  it("name kit the catalog actually has", () => {
    // Pinned so a broken parse cannot turn the loop below into a no-op.
    expect(REAL_SLUGS.size).toBe(49);

    // A typo here would ship a chip that ticks nothing and quietly shrink the
    // planner's candidate pool for anyone who pressed that gym.
    for (const type of GYM_TYPES) {
      for (const slug of type.slugs) {
        expect(REAL_SLUGS.has(slug), `${type.id} names ${slug}`).toBe(true);
      }
    }
  });

  it("all include bodyweight and none is empty", () => {
    expect(GYM_TYPES).toHaveLength(5);
    for (const type of GYM_TYPES) {
      expect(type.slugs.length).toBeGreaterThan(0);
      expect(type.slugs).toContain("bodyweight");
    }
  });

  it("hold the sizes the accepted design settled on, including bodyweight only", () => {
    expect(Object.fromEntries(GYM_TYPES.map((t) => [t.id, t.slugs.length]))).toEqual({
      commercial: 35,
      home: 20,
      hotel: 8,
      minimal: 6,
      bodyweight: 1,
    });
  });

  it("give a commercial gym its machines and cardio floor, and a home gym none of them", () => {
    const added = ["machine", "smith-machine", "stepmill", "ski-erg"];

    for (const slug of added) {
      expect(gymType("commercial").slugs, slug).toContain(slug);
      expect(gymType("home").slugs, slug).not.toContain(slug);
    }
  });

  it("select their kit, sorted, and only what this catalog carries", () => {
    // The fixture holds five of the commercial gym's thirty-five slugs; the
    // rest of its kit is absent from this catalog and must not reach the
    // selection just because the gym type names it.
    expect(gymTypeSelection(gymType("commercial"), CATALOG)).toEqual([
      "barbell",
      "bodyweight",
      "dumbbell",
      "resistance-band",
      "sled",
    ]);
    expect(gymTypeSelection(gymType("minimal"), CATALOG)).toEqual([
      "bodyweight",
      "resistance-band",
    ]);
    // A hotel has no barbell and no sled.
    expect(gymTypeSelection(gymType("hotel"), CATALOG)).toEqual([
      "bodyweight",
      "dumbbell",
      "resistance-band",
    ]);
  });

  it("never select an uncategorised row, which is nobody's known kit", () => {
    for (const type of GYM_TYPES) {
      expect(gymTypeSelection(type, CATALOG)).not.toContain("mystery-widget");
    }
  });

  it("match only while the selection is still exactly that kit", () => {
    const commercial = gymType("commercial");
    const kit = gymTypeSelection(commercial, CATALOG);

    expect(matchesGymType(commercial, CATALOG, kit)).toBe(true);
    expect(matchesGymType(commercial, CATALOG, kit.slice(1))).toBe(false);
    expect(matchesGymType(commercial, CATALOG, [...kit, "mystery-widget"])).toBe(false);
    expect(matchesGymType(commercial, CATALOG, [])).toBe(false);
    // Order is not part of the answer: the form stores ticks in press order.
    expect(matchesGymType(commercial, CATALOG, [...kit].reverse())).toBe(true);
  });

  it("never claim a gym whose kit this catalog cannot supply", () => {
    // A catalog holding none of a gym type's slugs filters that kit to nothing,
    // and set equality alone would call nothing equal to an empty selection —
    // lighting a button on a blank form for a gym nobody can select.
    const bare: EquipmentCatalogItem[] = [
      { slug: "mystery-widget", name: "Mystery Widget", category: null },
    ];

    for (const type of GYM_TYPES) {
      expect(gymTypeSelection(type, bare)).toEqual([]);
      expect(matchesGymType(type, bare, [])).toBe(false);
    }
  });
});

describe("select all and the counts", () => {
  it("selects every slug, uncategorised rows included", () => {
    expect(allSlugs(CATALOG)).toEqual([
      "barbell",
      "bodyweight",
      "dumbbell",
      "mystery-widget",
      "resistance-band",
      "sled",
    ]);
  });

  it("counts selected against total for each bucket that has rows", () => {
    const counts = countByBucket(CATALOG, ["barbell", "mystery-widget"]);

    expect(counts.get("commercial-gym")).toEqual({ selected: 1, total: 2 });
    expect(counts.get("specialty")).toEqual({ selected: 0, total: 1 });
    expect(counts.get(null)).toEqual({ selected: 1, total: 1 });
    // The same buckets the headings render, in the same order.
    expect([...counts.keys()]).toEqual([...groupByBucket(CATALOG).keys()]);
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
});
