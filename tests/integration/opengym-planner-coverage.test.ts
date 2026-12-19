import { readFileSync } from "node:fs";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { BUILT_IN_CARDIO_SLUGS } from "@/domain/planning/cardio-block";
import type {
  PlanCandidate,
  PlanDraftPayload,
  PlannerProfile,
} from "@/domain/planning/contract";
import {
  isChestPress,
  isRow,
  isVerticalPull,
  kneeStyleOf,
  variationPenalty,
} from "@/domain/planning/exercise-name-traits";
import { REQUIRED_GROUPS, type DayKind } from "@/domain/planning/muscle-coverage";
import { TEMPLATE_PATTERN_SLUGS } from "@/domain/planning/pattern-slugs";
import {
  coverageFeasible,
  templateFirstCycle,
} from "@/domain/planning/template-first-cycle";
import { validateFirstCycle } from "@/domain/planning/validate-first-cycle";
import {
  HEAVY_TARGET_GROUPS,
  toExerciseConfig,
} from "@/domain/progression/from-cyclefit";
import { GYM_TYPES, type GymTypeId } from "@/lib/onboarding/equipment-presets";
import {
  COMMON_RESTRICTION_PATTERN_SLUGS,
  RESTRICTION_EXAMPLES,
} from "@/lib/onboarding/restrictions";
import { db, pool as dbPool } from "@/server/db/client";
import {
  equipment,
  exerciseImportRecords,
  exerciseMovementPatterns,
  exercises,
  externalReferences,
  importRuns,
  movementPatterns,
  userEquipment,
  users,
} from "@/server/db/schema";
import {
  runOpenGymImport,
  type ImporterDatabase,
} from "@/server/imports/opengym/importer";
import { findPlanningCandidates } from "@/server/repositories/planning-candidates";
import { resetCatalog } from "../fixtures/exercise-catalog";

/**
 * The deterministic planner over the real openGym catalog.
 *
 * The whole bundle is imported once, through the real importer, beside the
 * built-in cardio rows the migrations write. Each onboarding preset then gets
 * a user with exactly its equipment, and the template plans for them from the
 * pool the repository reads. What is asserted is what a new user would see: no
 * slot left empty, every split day able to cover its muscle groups, the
 * machines a commercial gym has actually planned, and the cardio block still
 * opening on a built-in row.
 */

const PRESETS = [
  "commercial",
  "home",
  "bodyweight",
] as const satisfies readonly GymTypeId[];
type Preset = (typeof PRESETS)[number];

/** A Monday, so the available-day lists below start the week on day one. */
const STARTS_ON = "2026-09-07";
const WEEKDAYS = [1, 2, 3, 4, 5, 6, 0];

/** Two and three days are full body, four upper/lower, five and six push, pull, legs. */
const WEEK_SIZES = [3, 4, 5, 6] as const;

/** The built-in cardio rows and their vocabulary, as the migrations write them. */
const BUILT_IN_STATEMENTS = [
  "0025_cardio-catalog-and-profile-toggle.sql",
  "0026_low-impact-cardio-catalog.sql",
  "0038_opengym-equipment-and-instructions.sql",
].flatMap((file) =>
  readFileSync(new URL(`../../drizzle/${file}`, import.meta.url), "utf8")
    .split("--> statement-breakpoint")
    .map((statement) =>
      statement
        .split("\n")
        .filter((line) => !line.startsWith("--"))
        .join("\n")
        .trim(),
    )
    .filter((statement) => statement.startsWith("INSERT INTO")),
);

const EMPTY_SLOT_WARNING =
  /^No .+ exercises are available with the equipment on hand\.$/;
const DROPPED_GROUP_WARNING = /leaves no room for/;

const userIdByPreset = new Map<Preset, string>();

function profile(overrides: Partial<PlannerProfile> = {}): PlannerProfile {
  return {
    goal: "Build strength",
    experience: "beginner",
    availableDays: WEEKDAYS.slice(0, 3),
    maxWorkoutMinutes: 60,
    effortScale: "rir",
    noveltyPreference: "balanced",
    unitSystem: "metric",
    restrictions: [],
    ...overrides,
  };
}

async function poolFor(
  preset: Preset,
  experience: PlannerProfile["experience"] = "beginner",
): Promise<PlanCandidate[]> {
  const userId = userIdByPreset.get(preset);
  if (!userId) throw new Error(`no user for ${preset}`);
  const { candidates } = await findPlanningCandidates(userId, experience);
  return candidates;
}

function plan(
  input: PlannerProfile,
  pool: readonly PlanCandidate[],
): { draft: PlanDraftPayload; rows: PlanCandidate[] } {
  const draft = templateFirstCycle(input, pool, STARTS_ON);
  const byId = new Map(pool.map((candidate) => [candidate.exerciseId, candidate]));
  const rows = draft.days.flatMap((day) =>
    day.exercises.map((row) => {
      const candidate = byId.get(row.exerciseId);
      if (!candidate) throw new Error(`plan names ${row.exerciseId}, not in the pool`);
      return candidate;
    }),
  );
  return { draft, rows };
}

function validate(
  draft: PlanDraftPayload,
  input: PlannerProfile,
  pool: readonly PlanCandidate[],
) {
  let counter = 0;
  return validateFirstCycle(draft, {
    coverage: "error",
    startsOn: STARTS_ON,
    profile: input,
    candidatesById: new Map(pool.map((candidate) => [candidate.exerciseId, candidate])),
    userEquipmentSlugs: new Set(pool.map((candidate) => candidate.equipmentSlug)),
    restrictedPatternSlugs: new Set(),
    restrictedExerciseIds: new Set(),
    newId: () => {
      counter += 1;
      return `00000000-0000-4000-9000-${String(counter).padStart(12, "0")}`;
    },
  });
}

async function resetKnowledgeBase(): Promise<void> {
  await db.delete(users);
  await db.delete(exerciseImportRecords);
  await db.delete(importRuns);
  await db.delete(externalReferences);
  await resetCatalog();
}

beforeAll(async () => {
  await resetKnowledgeBase();
  for (const statement of BUILT_IN_STATEMENTS) await db.execute(sql.raw(statement));

  const outcome = await runOpenGymImport({
    db: db as unknown as ImporterDatabase,
    adoption: {},
    retireWorkbook: false,
    dryRun: false,
  });
  expect(outcome.counts.inserted).toBeGreaterThan(4000);

  const equipmentRows = await db
    .select({ id: equipment.id, slug: equipment.slug })
    .from(equipment);
  const idBySlug = new Map(equipmentRows.map((row) => [row.slug, row.id]));

  for (const preset of PRESETS) {
    const userId = uuidv7();
    userIdByPreset.set(preset, userId);
    await db
      .insert(users)
      .values({ id: userId, username: `opengym-${preset}`, displayName: preset });

    const gym = GYM_TYPES.find((candidate) => candidate.id === preset);
    if (!gym) throw new Error(`no preset ${preset}`);
    // A preset slug no imported exercise uses has no row on this catalog; it
    // would add no candidate either way.
    const owned = gym.slugs.flatMap((slug) => {
      const id = idBySlug.get(slug);
      return id ? [{ userId, equipmentId: id }] : [];
    });
    await db.insert(userEquipment).values(owned);
  }
}, 120_000);

afterAll(async () => {
  await resetKnowledgeBase();
  await dbPool.end();
});

describe("the imported catalog has every pattern the planner and the picker name", () => {
  it("holds an active rank-1 exercise for every template and restriction chip pattern", async () => {
    const counts = await db
      .select({
        slug: movementPatterns.slug,
        count: sql<number>`count(*)::int`,
      })
      .from(exerciseMovementPatterns)
      .innerJoin(
        movementPatterns,
        eq(movementPatterns.id, exerciseMovementPatterns.movementPatternId),
      )
      .innerJoin(exercises, eq(exercises.id, exerciseMovementPatterns.exerciseId))
      .where(and(eq(exerciseMovementPatterns.rank, 1), eq(exercises.active, true)))
      .groupBy(movementPatterns.slug);
    const countOf = new Map(counts.map((row) => [row.slug, row.count]));

    const named = new Set<string>([
      ...Object.keys(TEMPLATE_PATTERN_SLUGS),
      ...RESTRICTION_EXAMPLES.flatMap((example) => example.patternSlugs),
      ...COMMON_RESTRICTION_PATTERN_SLUGS,
    ]);
    for (const slug of named) {
      expect(countOf.get(slug) ?? 0, slug).toBeGreaterThan(0);
    }
  });
});

describe.each(PRESETS)("the template on the %s preset", (preset) => {
  it.each(WEEK_SIZES)(
    "fills every slot of a %i-day week, and the gates accept it",
    async (days) => {
      const pool = await poolFor(preset);
      const input = profile({ availableDays: WEEKDAYS.slice(0, days) });
      const { draft } = plan(input, pool);

      expect(
        draft.warnings.filter((warning) => EMPTY_SLOT_WARNING.test(warning)),
      ).toEqual([]);
      expect(
        draft.warnings.filter((warning) => DROPPED_GROUP_WARNING.test(warning)),
      ).toEqual([]);
      const training = draft.days.slice(0, 7).filter((day) => !day.isRest);
      expect(training).toHaveLength(days);
      for (const day of training) expect(day.exercises.length).toBeGreaterThan(3);

      const result = validate(draft, input, pool);
      expect(result.ok ? [] : result.errors).toEqual([]);
    },
  );

  it.each(Object.keys(REQUIRED_GROUPS) as DayKind[])(
    "lets a %s day cover every group it needs",
    async (kind) => {
      const pool = await poolFor(preset);
      expect(coverageFeasible(kind, profile(), pool)).toEqual(REQUIRED_GROUPS[kind]);
    },
  );

  it("offers a leg curl a leg day's hamstring slot can take", async () => {
    const pool = await poolFor(preset);
    expect(pool.some((candidate) => candidate.patternSlug === "knee-flexion")).toBe(
      true,
    );

    // With bridges and hip thrusts kept out, as a restriction on them does,
    // the hamstring accessory is a leg curl rather than nothing.
    const withoutBridges = pool.filter(
      (candidate) => candidate.patternSlug !== "hip-extension",
    );
    const { draft, rows } = plan(
      profile({ availableDays: WEEKDAYS.slice(0, 5), maxWorkoutMinutes: 90 }),
      withoutBridges,
    );
    const legDay = draft.days.find((day) => day.name === "Legs");
    expect(legDay).toBeDefined();
    const legDayIds = new Set(legDay?.exercises.map((row) => row.exerciseId));
    expect(
      rows.some(
        (row) => legDayIds.has(row.exerciseId) && row.patternSlug === "knee-flexion",
      ),
    ).toBe(true);
  });

  it("opens the cardio block on a built-in row", async () => {
    const pool = await poolFor(preset);
    const { draft } = plan(
      profile({
        availableDays: WEEKDAYS.slice(0, 5),
        maxWorkoutMinutes: 90,
        includeCardio: true,
      }),
      pool,
    );
    const builtIn = new Set<string>(BUILT_IN_CARDIO_SLUGS);
    const slugById = new Map(
      pool.map((candidate) => [candidate.exerciseId, candidate]),
    );
    const cardio = draft.days
      .flatMap((day) => day.exercises)
      .map((row) => slugById.get(row.exerciseId))
      .filter((candidate) => candidate?.modality === "cardio");

    expect(cardio.length).toBeGreaterThan(0);
    for (const candidate of cardio) {
      expect(builtIn.has(candidate?.slug ?? ""), candidate?.name).toBe(true);
    }
  });
});

describe.each(PRESETS)("the lifts a %s push, pull, legs week opens on", (preset) => {
  /**
   * What a coach would write first on each day, checked by name: a bench or
   * chest press (a push-up without kit) to open push day, a pulldown or
   * pull-up and a row on pull day, a squat on leg day, and nothing that is a
   * filmed duplicate, a one-sided variant or a household stand-in among them.
   */
  it.each(["beginner", "intermediate"] as const)("at %s level", async (experience) => {
    const pool = await poolFor(preset, experience);
    const { draft } = plan(
      profile({ experience, availableDays: WEEKDAYS.slice(0, 5) }),
      pool,
    );
    const nameById = new Map(
      pool.map((candidate) => [candidate.exerciseId, candidate.name]),
    );
    const opening = (dayName: string) => {
      const day = draft.days.find((candidate) => candidate.name === dayName);
      if (!day) throw new Error(`no ${dayName} day`);
      return day.exercises.slice(0, 2).map((row) => nameById.get(row.exerciseId) ?? "");
    };

    const push = opening("Push");
    const pull = opening("Pull");
    const legs = opening("Legs");
    const summary = JSON.stringify({ push, pull, legs });
    const [firstPush = ""] = push;

    expect(
      isChestPress(firstPush) || /\bpush[- ]?ups?\b/i.test(firstPush),
      summary,
    ).toBe(true);
    expect(pull.some(isRow), summary).toBe(true);
    if (pool.some((candidate) => isVerticalPull(candidate.name))) {
      expect(pull.some(isVerticalPull), summary).toBe(true);
    }
    expect(
      legs.some((name) => kneeStyleOf(name) === "squat"),
      summary,
    ).toBe(true);
    for (const name of [...push, ...pull, ...legs]) {
      expect(variationPenalty(name), `${name} in ${summary}`).toBe(0);
    }
    if (preset !== "bodyweight" && experience === "intermediate") {
      expect(firstPush, summary).toMatch(/^Barbell /);
    }
  });
});

describe("machines on the commercial preset", () => {
  it.each(WEEK_SIZES)(
    "plans a machine or cable lift in a %i-day week",
    async (days) => {
      const pool = await poolFor("commercial");
      const { rows } = plan(profile({ availableDays: WEEKDAYS.slice(0, days) }), pool);
      const machineWork = rows.filter((row) =>
        ["machine", "smith-machine", "cable"].includes(row.equipmentSlug),
      );
      expect(machineWork.length).toBeGreaterThan(0);
    },
  );
});

describe("the default load step on the imported catalog", () => {
  /** The broad groups the import files as `target` on leg and back work. */
  const LEG_AND_BACK = ["quadriceps", "hamstrings", "glutes", "calves", "back"];

  it("steps every leg and back lift in fives and every other lift in smaller steps", async () => {
    const pools = await Promise.all(
      PRESETS.map((preset) => poolFor(preset, "advanced")),
    );
    const loaded = pools
      .flat()
      .filter((candidate) => candidate.modality === "strength");
    const isUpperOf = (candidate: PlanCandidate) =>
      toExerciseConfig(
        {
          sets: 3,
          repMin: 5,
          repMax: 5,
          targetDurationSeconds: null,
          progressionStrategy: "linear",
          progressionConfig: null,
        },
        { modality: "strength", targetMuscleSlugs: candidate.targetMuscles ?? [] },
        "kg",
      ).isUpper;

    for (const group of LEG_AND_BACK) expect(HEAVY_TARGET_GROUPS).toContain(group);

    const legAndBack = loaded.filter((candidate) =>
      (candidate.targetMuscles ?? []).some((slug) => LEG_AND_BACK.includes(slug)),
    );
    expect(legAndBack.some((row) => row.patternSlug === "knee-flexion")).toBe(true);
    expect(legAndBack.some((row) => row.patternSlug === "hip-hinge")).toBe(true);
    expect(legAndBack.some((row) => row.patternSlug === "horizontal-pull")).toBe(true);
    for (const candidate of legAndBack)
      expect(isUpperOf(candidate), candidate.name).toBe(false);

    const chest = loaded.filter((candidate) =>
      (candidate.targetMuscles ?? []).includes("chest"),
    );
    expect(chest.length).toBeGreaterThan(0);
    for (const candidate of chest)
      expect(isUpperOf(candidate), candidate.name).toBe(true);
  });
});
