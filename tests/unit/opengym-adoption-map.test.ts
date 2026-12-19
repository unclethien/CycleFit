import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  assignProposals,
  compareProfiles,
  entryImplements,
  movementWords,
  rankCandidates,
  workbookImplements,
  type Profile,
  type Ranked,
} from "../../scripts/catalog/propose-adoption";
import { adoptionMapSchema } from "@/server/imports/opengym/adoption-map";
import {
  BUILTIN_DUPLICATES,
  DEFAULT_ADOPTION_MAP_PATH,
  describeMismatch,
  loadBundle,
  takesLoad,
} from "@/server/imports/opengym/importer";
import { toCatalogRow } from "@/server/imports/opengym/taxonomy";

/**
 * The reviewed adoption map and the rules that proposed it.
 *
 * The workbook is gone from the repository, so the workbook side of each
 * adoption is the `expect` block the proposal froze from the rehearsal restore:
 * the four fields session start and History read live. The bundle side is
 * computed here, so a bundle or taxonomy change that would make the importer
 * refuse an adoption fails this test first.
 */

const bundle = loadBundle();
const specs = new Map(
  bundle.entries.map((entry) => [entry.id, toCatalogRow(entry, bundle.commit)]),
);
const map = adoptionMapSchema.parse(
  JSON.parse(readFileSync(DEFAULT_ADOPTION_MAP_PATH, "utf8")) as unknown,
);
const adoptions = Object.entries(map).flatMap(([slug, outcome]) =>
  "openGymId" in outcome ? [{ slug, ...outcome }] : [],
);

describe("the committed adoption map", () => {
  it("passes the schema and names at least one adoption", () => {
    expect(Object.keys(map).length).toBeGreaterThan(0);
    expect(adoptions.length).toBeGreaterThan(0);
  });

  it("is one-to-one: no openGym entry is adopted twice", () => {
    const ids = adoptions.map((adoption) => adoption.openGymId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("adopts only bundle entries the importer would write", () => {
    for (const { slug, openGymId } of adoptions) {
      expect(specs.has(openGymId), `${slug} -> ${openGymId}`).toBe(true);
      expect(BUILTIN_DUPLICATES[openGymId], `${slug} -> ${openGymId}`).toBeUndefined();
    }
  });

  it("records the workbook row's live-read fields for every adoption", () => {
    for (const adoption of adoptions) {
      expect(adoption.expect, adoption.slug).toBeDefined();
    }
  });

  it("never pairs rows that differ in modality, laterality, assisted or load-taking", () => {
    for (const { slug, openGymId, expect: frozen } of adoptions) {
      const spec = specs.get(openGymId);
      if (!spec || !frozen) throw new Error(`${slug} has no entry or no expect block`);

      const differences = describeMismatch(
        frozen,
        frozen.takesLoad,
        spec,
        takesLoad(spec.equipment.map((item) => item.slug)),
      );
      expect(differences, `${slug} -> ${openGymId} (${spec.name})`).toEqual([]);
    }
  });
});

function profile(overrides: Partial<Profile> = {}): Profile {
  return {
    modality: "strength",
    laterality: "bilateral",
    assisted: false,
    takesLoad: true,
    primaryEquipment: "dumbbell",
    rank1Pattern: "horizontal-push",
    targetGroups: new Set(["chest"]),
    words: new Set(["bench", "press"]),
    implements: null,
    ...overrides,
  };
}

describe("movement words", () => {
  it("drops the implement, double and single, and filler", () => {
    expect(movementWords("Double Dumbbell Bench Press")).toEqual(
      new Set(["bench", "press"]),
    );
    expect(movementWords("Single Kettlebell Swing")).toEqual(new Set(["swing"]));
  });

  it("folds plurals and spellings of the same word", () => {
    expect(movementWords("Double Dumbbell Bicep Curl")).toEqual(
      movementWords("dumbbell biceps curl"),
    );
    expect(movementWords("EZ Bar Floor Skull Crusher")).toEqual(
      movementWords("ez barbell floor skullcrusher"),
    );
    expect(movementWords("Bar Chin Up")).toEqual(movementWords("bar chin-up"));
  });

  it("keeps the words that make a different exercise", () => {
    expect(movementWords("Barbell Box Back Squat")).toEqual(
      new Set(["box", "back", "squat"]),
    );
    expect(movementWords("Lever Bent Over Row").has("lever")).toBe(true);
  });
});

describe("implement count", () => {
  it("reads it from the workbook name", () => {
    expect(workbookImplements("Double Kettlebell Romanian Deadlift")).toBe("two");
    expect(workbookImplements("Single Dumbbell Row")).toBe("one");
    expect(workbookImplements("Barbell Shrug")).toBeNull();
  });

  it("reads it from the entry's text", () => {
    expect(entryImplements("Hold a dumbbell in each hand.")).toBe("two");
    expect(entryImplements("Hold a kettlebell in front of your thighs.")).toBe("one");
    expect(entryImplements("Lie on the floor.")).toBeNull();
  });
});

describe("comparing a candidate", () => {
  it("is high confidence for the same equipment, words, pattern and target", () => {
    expect(compareProfiles(profile(), profile())).toMatchObject({
      score: 100,
      confidence: "high",
    });
  });

  it("refuses any change to the four live-read fields", () => {
    for (const change of [
      { modality: "bodyweight" },
      { laterality: "unilateral" },
      { assisted: true },
      { takesLoad: false },
    ] satisfies Partial<Profile>[]) {
      expect(
        compareProfiles(profile(), profile(change)),
        JSON.stringify(change),
      ).toBeNull();
    }
  });

  it("never proposes a candidate with a missing or extra movement word", () => {
    const box = profile({ words: new Set(["box", "back", "squat"]) });
    const plain = profile({ words: new Set(["squat"]) });
    expect(compareProfiles(box, plain)?.confidence).toBeNull();
    expect(compareProfiles(plain, box)?.confidence).toBeNull();
  });

  it("treats an implicit stance word as the same movement", () => {
    const standing = profile({ words: new Set(["standing", "bench", "press"]) });
    expect(compareProfiles(profile(), standing)?.confidence).toBe("high");
  });

  it("is low confidence when the pattern or the target group differs", () => {
    expect(
      compareProfiles(profile(), profile({ rank1Pattern: "vertical-push" }))
        ?.confidence,
    ).toBe("low");
    expect(
      compareProfiles(profile(), profile({ targetGroups: new Set(["triceps"]) }))
        ?.confidence,
    ).toBe("low");
  });

  it("never proposes other equipment", () => {
    expect(
      compareProfiles(profile(), profile({ primaryEquipment: "kettlebell" }))
        ?.confidence,
    ).toBeNull();
  });

  it("never pairs two kettlebells with one", () => {
    const row = profile({ primaryEquipment: "kettlebell", implements: "two" });
    expect(
      compareProfiles(
        row,
        profile({ primaryEquipment: "kettlebell", implements: "one" }),
      ),
    ).toMatchObject({ confidence: null, sameImplements: false });
    expect(
      compareProfiles(
        row,
        profile({ primaryEquipment: "kettlebell", implements: "two" }),
      )?.confidence,
    ).toBe("high");
  });
});

describe("assigning proposals", () => {
  const candidate = (entryId: string, confidence: "high" | "low" | null): Ranked => ({
    entryId,
    name: entryId,
    match: {
      score: 100,
      confidence,
      missing: [],
      extra: [],
      sameEquipment: true,
      samePattern: true,
      sameTarget: true,
      sameImplements: true,
    },
  });

  it("lets a protected row choose first and keeps every entry to one row", () => {
    const proposals = assignProposals([
      {
        slug: "a-history-row",
        protected: false,
        candidates: [candidate("0001", "high")],
      },
      {
        slug: "b-planned-row",
        protected: true,
        candidates: [candidate("0001", "high")],
      },
    ]);

    expect(proposals).toEqual([
      { slug: "a-history-row", chosen: null, keep: "retire" },
      { slug: "b-planned-row", chosen: candidate("0001", "high"), keep: null },
    ]);
  });

  it("keeps a protected row as legacy and retires the rest without a proposable match", () => {
    const proposals = assignProposals([
      { slug: "planned", protected: true, candidates: [candidate("0002", null)] },
      { slug: "logged", protected: false, candidates: [] },
    ]);

    expect(proposals.map((proposal) => proposal.keep)).toEqual(["legacy", "retire"]);
  });

  it("ranks proposable candidates before better-scoring unproposable ones", () => {
    const ranked = rankCandidates(profile(), [
      {
        id: "0003",
        name: "other words",
        profile: profile({ words: new Set(["bench", "press", "incline"]) }),
      },
      {
        id: "0004",
        name: "same",
        profile: profile({ targetGroups: new Set(["shoulders"]) }),
      },
    ]);

    expect(ranked.map((item) => [item.entryId, item.match.confidence])).toEqual([
      ["0004", "low"],
      ["0003", null],
    ]);
  });
});
