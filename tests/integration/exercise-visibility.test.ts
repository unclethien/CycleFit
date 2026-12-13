import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, asc, eq, inArray } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { cyclePlanSchema, emptyCyclePlan } from "@/lib/cycles/plan-input";
import { exerciseListParamsSchema } from "@/lib/exercises/list-params";
import { db, pool } from "@/server/db/client";
import {
  equipment,
  estimated1rms,
  exerciseAliases,
  exerciseLogs,
  exerciseEmbeddings,
  exerciseMovementPatterns,
  exerciseSources,
  exerciseVariants,
  exercises,
  movementPatterns,
  personalRecords,
  plannedExercises,
  setLogs,
  userEquipment,
  userProfiles,
  users,
  workoutImportRecords,
  EMBEDDING_DIMENSIONS,
} from "@/server/db/schema";
import { searchByEmbedding } from "@/server/repositories/embeddings";
import { createCycle, UnknownExerciseError } from "@/server/repositories/cycle-editor";
import {
  createCustomExercise,
  findExerciseBySlug,
  findExerciseNamesByIds,
  findExercisesByIds,
  findMatchingCatalog,
  listExercises,
} from "@/server/repositories/exercises";
import {
  createInspiration,
  findInspiration,
  insertCandidates,
  setInspirationStatus,
} from "@/server/repositories/inspirations";
import {
  findPlanningCandidates,
  findPlanningCandidatesByIds,
} from "@/server/repositories/planning-candidates";
import {
  listBodyRegions,
  listCategories,
  listExerciseTaxonomy,
} from "@/server/repositories/taxonomy";
import { readLoggedExercises } from "@/server/stats/repository";
import { activateCycle } from "@/server/services/cycle-activation";
import { searchExercises } from "@/server/services/exercise-search";
import {
  type CandidateDecision,
  decideCandidate,
  matchCandidates,
  matchingSnapshot,
} from "@/server/services/inspirations";
import { resolveMapping, startWorkoutImport } from "@/server/services/workout-import";
import { applyWorkoutOperation } from "@/server/services/workout-ops";
import { getWorkoutSnapshot } from "@/server/services/workout-snapshot";
import {
  EQUIPMENT_ITEMS,
  MOVEMENT_PATTERNS,
  MUSCLE_GROUPS,
  fixtureVector,
  resetCatalog,
  seedCatalog,
  type SeededCatalog,
} from "../fixtures/exercise-catalog";
import { seedSessionWithSets } from "../fixtures/session-with-sets";
import {
  buildStartSession,
  plannedForDay,
  resetWorkouts,
  seedPlan,
  valueLessTargetFor,
} from "../fixtures/workout-plan";

/**
 * One user's private exercises, seen from another user.
 *
 * The built-in catalog is shared; an exercise a person created by hand, or
 * approved from their inspiration inbox, belongs to them. Every read that can
 * surface an exercise has to apply that rule, so this file attacks the same two
 * private rows from user B through every one of those reads — and checks that
 * their owner, user A, still sees them through the same doors. The control on
 * each case is what stops a read that returns nothing at all from passing.
 */

const CHEST = MUSCLE_GROUPS[0];
const BARBELL = EQUIPMENT_ITEMS[0];
const PUSH = MOVEMENT_PATTERNS[0];

const CUSTOM_NAME = "Zebra Crawl Special";
const CUSTOM_ALIAS = "Quagga Shuffle Unique";
const INSPIRED_NAME = "Quokka Row Unique";
const INSPIRATION_URL = "https://clips.example.test/private-clip-7";
const A_CLIP_TITLE = "Aardvark private clip title";
const B_CLIP_TITLE = "Bonobo own clip title";
const PRIVATE_CATEGORY = "Private Facet Category";
const PRIVATE_REGION = "Private Facet Region";
const MODEL = "visibility-fixture-model";

const NOW = new Date("2026-08-25T18:00:00Z");
const NO_MODEL = { gateway: null } as const;

/** Postgres SQLSTATE for a foreign-key violation. */
const FOREIGN_KEY_VIOLATION = "23503";

function hasSqlState(error: unknown, code: string): boolean {
  for (let current = error, depth = 0; depth < 5; depth += 1) {
    if (typeof current !== "object" || current === null) return false;
    if ((current as { code?: unknown }).code === code) return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

let catalog: SeededCatalog;
let userA: string;
let userB: string;
let customId: string;
let customSlug: string;
let inspiredId: string;
let inspiredSlug: string;

async function addUser(username: string): Promise<string> {
  const id = uuidv7();
  await db.insert(users).values({ id, username, displayName: username });
  await db.insert(userProfiles).values({ userId: id, timezone: "America/Chicago" });
  return id;
}

async function equipBarbell(userId: string): Promise<void> {
  const [row] = await db
    .select({ id: equipment.id })
    .from(equipment)
    .where(eq(equipment.slug, BARBELL.slug));
  if (!row) throw new Error("fixture has no barbell");
  await db.insert(userEquipment).values({ userId, equipmentId: row.id });
}

/** Gives a row the rank-1 pattern, laterality and facets the planner reads. */
async function makePlannable(exerciseId: string, withFacets: boolean): Promise<void> {
  const [pattern] = await db
    .select({ id: movementPatterns.id })
    .from(movementPatterns)
    .where(eq(movementPatterns.slug, PUSH.slug));
  if (!pattern) throw new Error("fixture has no push pattern");

  await db
    .insert(exerciseMovementPatterns)
    .values({ exerciseId, movementPatternId: pattern.id, rank: 1 })
    .onConflictDoNothing();
  await db
    .update(exercises)
    .set({
      laterality: "bilateral",
      ...(withFacets ? { category: PRIVATE_CATEGORY, bodyRegion: PRIVATE_REGION } : {}),
    })
    .where(eq(exercises.id, exerciseId));
}

async function slugOf(exerciseId: string): Promise<string> {
  const [row] = await db
    .select({ slug: exercises.slug })
    .from(exercises)
    .where(eq(exercises.id, exerciseId));
  if (!row) throw new Error("exercise vanished");
  return row.slug;
}

/** An inbox entry for `userId` with one unnamed candidate waiting on a decision. */
async function inboxEntry(
  userId: string,
  input: { title: string; url: string | null; proposedName: string },
): Promise<{ inspirationId: string; candidateId: string }> {
  const inspirationId = await createInspiration(db, {
    userId,
    sourceUrl: input.url,
    title: input.title,
    resolver: "upload",
  });
  const [candidateId] = await insertCandidates(db, [
    { inspirationId, proposedName: input.proposedName, confidence: 1, position: 0 },
  ]);
  if (candidateId === undefined) throw new Error("candidate was not stored");
  await setInspirationStatus(db, inspirationId, "needs_review");
  return { inspirationId, candidateId };
}

const CREATE_NEW: CandidateDecision = {
  outcome: "create_new",
  modality: "strength",
  movementPatternSlug: PUSH.slug,
  muscleSlugs: [CHEST.child.slug],
  equipmentSlugs: [BARBELL.slug],
};

beforeEach(async () => {
  await resetWorkouts();
  await db.delete(users);
  await resetCatalog();
  catalog = await seedCatalog();

  userA = await addUser("exercise-visibility-a");
  userB = await addUser("exercise-visibility-b");
  await equipBarbell(userA);
  await equipBarbell(userB);

  const custom = await createCustomExercise({
    name: CUSTOM_NAME,
    modality: "strength",
    muscleSlugs: [CHEST.child.slug],
    equipmentSlugs: [BARBELL.slug],
    createdBy: userA,
  });
  if (!custom.ok) throw new Error("custom fixture refused");
  customId = custom.id;
  customSlug = custom.slug;
  await makePlannable(customId, true);
  await db.insert(exerciseAliases).values({
    id: uuidv7(),
    exerciseId: customId,
    alias: CUSTOM_ALIAS,
    normalizedAlias: "quagga-shuffle-unique",
    source: "fixture",
  });

  const entry = await inboxEntry(userA, {
    title: A_CLIP_TITLE,
    url: INSPIRATION_URL,
    proposedName: INSPIRED_NAME,
  });
  const decided = await decideCandidate(userA, entry.candidateId, CREATE_NEW, NO_MODEL);
  if (!decided.ok || decided.exerciseId === null) {
    throw new Error("inspiration fixture refused");
  }
  inspiredId = decided.exerciseId;
  inspiredSlug = await slugOf(inspiredId);
});

afterAll(async () => {
  await resetWorkouts();
  await db.delete(users);
  await resetCatalog();
  await pool.end();
});

function listParams(overrides: Record<string, unknown> = {}) {
  return exerciseListParamsSchema.parse({ active: "all", pageSize: 100, ...overrides });
}

describe("library list and search", () => {
  it("hides another user's exercises from the list, by name and by alias", async () => {
    for (const q of ["Zebra Crawl", CUSTOM_ALIAS, "Quokka Row"]) {
      const asB = await listExercises(listParams({ q }), userB);
      expect(asB.rows).toEqual([]);
      expect(asB.totalCount).toBe(0);
    }

    const everything = await listExercises(listParams(), userB);
    expect(everything.rows.map((row) => row.id)).not.toContain(customId);
    expect(everything.rows.map((row) => row.id)).not.toContain(inspiredId);
    expect(everything.totalCount).toBe(catalog.idByIndex.length);
  });

  it("still shows them to their owner", async () => {
    const byName = await listExercises(listParams({ q: "Zebra Crawl" }), userA);
    expect(byName.rows.map((row) => row.id)).toEqual([customId]);
    const byAlias = await listExercises(listParams({ q: CUSTOM_ALIAS }), userA);
    expect(byAlias.rows.map((row) => row.id)).toEqual([customId]);
    const inspired = await listExercises(listParams({ q: "Quokka Row" }), userA);
    expect(inspired.rows.map((row) => row.id)).toEqual([inspiredId]);
    expect(inspired.rows[0]?.custom).toBe(true);
  });

  it("applies the same rule to the search service", async () => {
    const asB = await searchExercises(listParams({ q: "Zebra Crawl" }), userB);
    expect(asB.ok && asB.result.totalCount).toBe(0);
    const asA = await searchExercises(listParams({ q: "Zebra Crawl" }), userA);
    expect(asA.ok && asA.result.totalCount).toBe(1);
  });

  it("does not let a filter facet count another user's row", async () => {
    const withFacet = await listExercises(
      listParams({ category: [PRIVATE_CATEGORY] }),
      userB,
    );
    expect(withFacet.totalCount).toBe(0);
    const owner = await listExercises(
      listParams({ category: [PRIVATE_CATEGORY] }),
      userA,
    );
    expect(owner.totalCount).toBe(1);

    expect(await listCategories(userB)).not.toContain(PRIVATE_CATEGORY);
    expect(await listBodyRegions(userB)).not.toContain(PRIVATE_REGION);
    expect(await listCategories(userA)).toContain(PRIVATE_CATEGORY);
    expect((await listExerciseTaxonomy(userB)).bodyRegions).not.toContain(
      PRIVATE_REGION,
    );
  });

  it("hydrates and names only what the viewer may see", async () => {
    const ids = [customId, inspiredId, catalog.idByIndex[0] as string];

    expect((await findExercisesByIds(ids, userB)).map((row) => row.id)).toEqual([
      catalog.idByIndex[0],
    ]);
    expect((await findExerciseNamesByIds(ids, userB)).map((row) => row.id)).toEqual([
      catalog.idByIndex[0],
    ]);
    expect((await findExercisesByIds(ids, userA)).map((row) => row.id)).toEqual(ids);
    expect(
      (await findExerciseNamesByIds(ids, userA)).map((row) => row.id).sort(),
    ).toEqual([...ids].sort());
  });
});

describe("semantic search", () => {
  it("never returns another user's row, even as the nearest neighbour", async () => {
    await db.insert(exerciseEmbeddings).values({
      id: uuidv7(),
      exerciseId: customId,
      embeddingModel: MODEL,
      embeddingDimensions: EMBEDDING_DIMENSIONS,
      embedding: fixtureVector(200),
      contentHash: "visibility-private",
    });
    await db.insert(exerciseEmbeddings).values({
      id: uuidv7(),
      exerciseId: catalog.idByIndex[3] as string,
      embeddingModel: MODEL,
      embeddingDimensions: EMBEDDING_DIMENSIONS,
      embedding: fixtureVector(3),
      contentHash: "visibility-catalog",
    });

    const asB = await searchByEmbedding({
      embedding: fixtureVector(200),
      model: MODEL,
      limit: 10,
      viewerId: userB,
    });
    expect(asB.map((match) => match.exerciseId)).toEqual([catalog.idByIndex[3]]);

    const asA = await searchByEmbedding({
      embedding: fixtureVector(200),
      model: MODEL,
      limit: 10,
      viewerId: userA,
    });
    expect(asA[0]?.exerciseId).toBe(customId);
  });
});

describe("the detail page", () => {
  it("answers nothing for another user's slug, as it would for a missing one", async () => {
    expect(await findExerciseBySlug(customSlug, userB)).toBeNull();
    expect(await findExerciseBySlug(inspiredSlug, userB)).toBeNull();
    expect(await findExerciseBySlug("no-such-exercise-anywhere", userB)).toBeNull();

    expect((await findExerciseBySlug(customSlug, userA))?.id).toBe(customId);
    expect((await findExerciseBySlug(inspiredSlug, userA))?.id).toBe(inspiredId);
  });

  it("shows an inspiration's title and link to its owner only", async () => {
    const own = await findExerciseBySlug(inspiredSlug, userA);
    expect(own?.source?.name).toBe(A_CLIP_TITLE);
    expect(own?.source?.url).toBe(INSPIRATION_URL);

    // Even a row that somehow names the source cannot show it to a stranger.
    await db
      .update(exercises)
      .set({ createdBy: null })
      .where(eq(exercises.id, inspiredId));
    const stranger = await findExerciseBySlug(inspiredSlug, userB);
    expect(stranger?.source).toBeNull();
  });

  it("does not list another user's exercise as a variant", async () => {
    const base = catalog.idByIndex[0] as string;
    // The base exercise is shared; the variant row points at a private one.
    await db.insert(exerciseVariants).values({
      id: uuidv7(),
      baseExerciseId: base,
      variantExerciseId: customId,
      relationship: "variation",
    });

    const baseSlug = catalog.specByIndex[0]?.slug as string;
    expect((await findExerciseBySlug(baseSlug, userB))?.variants).toEqual([]);
    expect(
      (await findExerciseBySlug(baseSlug, userA))?.variants.map((row) => row.slug),
    ).toEqual([customSlug]);
  });
});

describe("the planner and coach pool", () => {
  it("offers the owner's exercises and nobody else's", async () => {
    const asB = await findPlanningCandidates(userB, "advanced");
    const ids = asB.candidates.map((row) => row.exerciseId);
    expect(ids).not.toContain(customId);
    expect(ids).not.toContain(inspiredId);
    expect(asB.candidates.map((row) => row.name)).not.toContain(CUSTOM_NAME);

    const asA = await findPlanningCandidates(userA, "advanced");
    expect(asA.candidates.map((row) => row.exerciseId)).toEqual(
      expect.arrayContaining([customId, inspiredId]),
    );
  });

  it("refuses to add another user's exercise back by id", async () => {
    expect(await findPlanningCandidatesByIds(userB, [customId, inspiredId])).toEqual(
      [],
    );
    expect(
      (await findPlanningCandidatesByIds(userA, [customId, inspiredId]))
        .map((row) => row.exerciseId)
        .sort(),
    ).toEqual([customId, inspiredId].sort());
  });
});

describe("saving, activating and starting a plan", () => {
  function planWith(exerciseId: string) {
    const plan = emptyCyclePlan("2026-09-07");
    const day = plan.days[0];
    if (!day) throw new Error("fixture plan has no first day");
    day.name = "Push";
    day.exercises = [
      {
        id: uuidv7(),
        exerciseId,
        groupId: null,
        sets: 3,
        repMin: 8,
        repMax: 12,
        progressionStrategy: "manual",
      },
    ] as never;
    return cyclePlanSchema.parse(plan);
  }

  it("refuses to save another user's exercise in the editor", async () => {
    await expect(createCycle(userB, planWith(customId))).rejects.toBeInstanceOf(
      UnknownExerciseError,
    );
    await expect(createCycle(userB, planWith(inspiredId))).rejects.toBeInstanceOf(
      UnknownExerciseError,
    );

    await expect(createCycle(userA, planWith(customId))).resolves.toEqual(
      expect.any(String),
    );
  });

  it("refuses to activate a plan that carries another user's exercise", async () => {
    const cycleId = await createCycle(userB, planWith(catalog.idByIndex[0] as string));
    await db
      .update(plannedExercises)
      .set({ exerciseId: customId })
      .where(
        inArray(
          plannedExercises.workoutDayId,
          (
            await db.query.workoutDays.findMany({
              columns: { id: true },
              where: (day, { eq: equal }) => equal(day.cycleId, cycleId),
            })
          ).map((day) => day.id),
        ),
      );

    const refused = await activateCycle(userB, cycleId, NOW);
    expect(refused).toMatchObject({ ok: false, reason: "invalid" });
    // The other user's exercise is never named to this one.
    expect(
      refused.ok === false && refused.reason === "invalid" && refused.problems,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          exerciseName: "Unavailable exercise",
          reason: expect.stringContaining("no longer available to you"),
        }),
      ]),
    );

    const own = await createCycle(userA, planWith(customId));
    expect((await activateCycle(userA, own, NOW)).ok).toBe(true);
  });

  it("refuses to start a workout with another user's exercise", async () => {
    const plan = await seedPlan({ userId: userB, catalog });
    const template = buildStartSession({ plan, dayOffset: 0 });
    const [log] = template.payload.exerciseLogs;
    if (!log) throw new Error("fixture produced no exercise log");

    const adHoc = async (exerciseId: string) => ({
      ...template,
      operationId: uuidv7(),
      entityId: uuidv7(),
      payload: {
        ...template.payload,
        cycleId: null,
        workoutDayId: null,
        exerciseLogs: [
          {
            ...log,
            id: uuidv7(),
            plannedExerciseId: null,
            exerciseId,
            targetSnapshot: await valueLessTargetFor({ ...log, exerciseId }),
          },
        ],
      },
    });

    const refused = await applyWorkoutOperation({
      userId: userB,
      operation: await adHoc(customId),
    });
    expect(refused.status).toBe("rejected");
    if (refused.status === "rejected") expect(refused.reason).toBe("not_found");

    const control = await applyWorkoutOperation({
      userId: userB,
      operation: await adHoc(catalog.idByIndex[0] as string),
    });
    expect(control.status).toBe("applied");
  });

  it("refuses a planned start whose row points at another user's exercise", async () => {
    const plan = await seedPlan({ userId: userB, catalog });
    const [first] = plannedForDay(plan, 0);
    if (!first) throw new Error("fixture produced no planned exercises");
    await db
      .update(plannedExercises)
      .set({ exerciseId: customId })
      .where(eq(plannedExercises.id, first.id));

    const start = buildStartSession({ plan, dayOffset: 0 });
    const log = start.payload.exerciseLogs.find(
      (entry) => entry.plannedExerciseId === first.id,
    );
    if (!log) throw new Error("fixture produced no matching log");
    log.exerciseId = customId;

    const outcome = await applyWorkoutOperation({ userId: userB, operation: start });
    expect(outcome.status).toBe("rejected");
  });
});

describe("workout history import", () => {
  const FILE = [
    "Date,Workout Name,Duration,Exercise Name,Set Order,Weight,Reps,Distance,Seconds,Notes,Workout Notes,RPE",
    `2026-08-03 07:12:00,Push Day,1h 5m,${CUSTOM_NAME},1,135,8,,,,,7.5`,
    "",
  ].join("\n");

  async function importAs(userId: string) {
    const outcome = await startWorkoutImport(userId, {
      fileName: "strong.csv",
      text: FILE,
      unit: "lb",
      timeZone: "America/Chicago",
    });
    if (!outcome.ok) throw new Error(`import refused: ${outcome.reason}`);

    return db
      .select({
        status: workoutImportRecords.status,
        exerciseId: workoutImportRecords.exerciseId,
      })
      .from(workoutImportRecords)
      .where(eq(workoutImportRecords.importRunId, outcome.runId))
      .orderBy(asc(workoutImportRecords.rowNumber));
  }

  it("never matches a name to another user's exercise", async () => {
    const asB = await importAs(userB);
    expect(asB.every((row) => row.exerciseId !== customId)).toBe(true);
    expect(asB.every((row) => row.status === "pending_mapping")).toBe(true);

    const asA = await importAs(userA);
    expect(asA.some((row) => row.exerciseId === customId)).toBe(true);
  });

  it("refuses to map a name onto another user's exercise", async () => {
    const outcome = await startWorkoutImport(userB, {
      fileName: "strong.csv",
      text: FILE,
      unit: "lb",
      timeZone: "America/Chicago",
    });
    if (!outcome.ok) throw new Error("import refused");

    expect(
      await resolveMapping(userB, outcome.runId, {
        sourceName: CUSTOM_NAME,
        exerciseId: customId,
      }),
    ).toEqual({ ok: false, reason: "unknown_exercise" });
  });

  it("offers only visible exercises to the matching ladder", async () => {
    expect((await findMatchingCatalog(userB)).map((row) => row.id)).not.toContain(
      customId,
    );
    expect((await findMatchingCatalog(userB)).map((row) => row.id)).not.toContain(
      inspiredId,
    );
    const asA = (await findMatchingCatalog(userA)).map((row) => row.id);
    expect(asA).toEqual(expect.arrayContaining([customId, inspiredId]));
  });
});

describe("the inspiration inbox", () => {
  it("never matches a candidate to another user's exercise", async () => {
    const entry = await inboxEntry(userB, {
      title: B_CLIP_TITLE,
      url: null,
      proposedName: INSPIRED_NAME,
    });

    await matchCandidates(userB, entry.inspirationId, matchingSnapshot(userB));

    const stored = await findInspiration(userB, entry.inspirationId);
    const ranked = stored?.candidates[0]?.matchResults?.ranked ?? [];
    expect(ranked.map((row) => row.exerciseId)).not.toContain(inspiredId);
    expect(ranked.map((row) => row.exerciseId)).not.toContain(customId);
  });

  it("answers not found for a decision that names another user's exercise", async () => {
    const entry = await inboxEntry(userB, {
      title: B_CLIP_TITLE,
      url: null,
      proposedName: "Anything",
    });

    expect(
      await decideCandidate(
        userB,
        entry.candidateId,
        { outcome: "link", exerciseId: customId },
        NO_MODEL,
      ),
    ).toEqual({ ok: false, reason: "not_found" });

    expect(
      await decideCandidate(
        userB,
        entry.candidateId,
        {
          outcome: "create_variant",
          baseExerciseId: inspiredId,
          relationship: "variation",
          modality: "strength",
          movementPatternSlug: PUSH.slug,
          muscleSlugs: [CHEST.child.slug],
          equipmentSlugs: [],
        },
        NO_MODEL,
      ),
    ).toEqual({ ok: false, reason: "not_found" });

    const stored = await findInspiration(userB, entry.inspirationId);
    expect(stored?.candidates[0]?.status).toBe("pending_review");
  });

  it("gives each user their own source row, even for the same link", async () => {
    const entry = await inboxEntry(userB, {
      title: B_CLIP_TITLE,
      url: INSPIRATION_URL,
      proposedName: "Marmot Press Unique",
    });
    const decided = await decideCandidate(
      userB,
      entry.candidateId,
      CREATE_NEW,
      NO_MODEL,
    );
    if (!decided.ok || decided.exerciseId === null) throw new Error("decision refused");

    const sources = await db
      .select({
        id: exerciseSources.id,
        ownerId: exerciseSources.ownerId,
        name: exerciseSources.name,
      })
      .from(exerciseSources)
      .where(eq(exerciseSources.kind, "inspiration"));

    expect(sources.map((row) => row.ownerId).sort()).toEqual([userA, userB].sort());
    expect(sources.find((row) => row.ownerId === userB)?.name).toBe(B_CLIP_TITLE);

    const own = await findExerciseBySlug(await slugOf(decided.exerciseId), userB);
    expect(own?.source?.name).toBe(B_CLIP_TITLE);
    expect(own?.source?.name).not.toBe(A_CLIP_TITLE);
  });
});

describe("creating an exercise", () => {
  const input = (name: string, createdBy: string) => ({
    name,
    modality: "strength" as const,
    muscleSlugs: [CHEST.child.slug],
    equipmentSlugs: [BARBELL.slug],
    createdBy,
  });

  it("lets another user reuse a name and never reveals the first one's slug", async () => {
    const created = await createCustomExercise(input(CUSTOM_NAME, userB));

    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.slug).not.toBe(customSlug);
    expect(created.slug).toMatch(/^zebra-crawl-special-[a-z0-9]{6}$/);
    expect(customSlug).toMatch(/^zebra-crawl-special-[a-z0-9]{6}$/);
  });

  it("reports a clash only against what the creator can see", async () => {
    const own = await createCustomExercise(input("Plank Hold Unique", userB));
    expect(own.ok).toBe(true);

    const repeat = await createCustomExercise(input("  plank hold unique ", userB));
    expect(repeat.ok).toBe(false);
    if (repeat.ok || own.ok === false) return;
    expect(repeat.slug).toBe(own.slug);

    const catalogName = catalog.specByIndex[0]?.name as string;
    const builtIn = await createCustomExercise(input(catalogName, userB));
    expect(builtIn.ok).toBe(false);
    if (builtIn.ok) return;
    expect(builtIn.slug).toBe(catalog.specByIndex[0]?.slug);
  });

  it("never answers a clash with another user's slug", async () => {
    const outcomes = await Promise.all([
      createCustomExercise(input(CUSTOM_NAME, userB)),
      createCustomExercise(input(CUSTOM_NAME, userB)),
    ]);

    expect(outcomes.filter((outcome) => outcome.ok)).toHaveLength(1);
    for (const outcome of outcomes) {
      expect(outcome.slug).not.toBe(customSlug);
    }

    const mine = await db
      .select({ id: exercises.id })
      .from(exercises)
      .where(and(eq(exercises.createdBy, userB), eq(exercises.name, CUSTOM_NAME)));
    expect(mine).toHaveLength(1);
  });
});

describe("substitution offers and the stats picker", () => {
  it("offers a private exercise as a substitute to its owner only", async () => {
    const planA = await seedPlan({
      userId: userA,
      catalog,
      startsOn: "2026-08-25",
    });
    const planB = await seedPlan({
      userId: userB,
      catalog,
      startsOn: "2026-08-25",
    });
    expect(planA.cycleId).not.toBe(planB.cycleId);

    // The shortlist is capped per anchor, so which of the owner's two private
    // exercises makes it is a ranking detail; that one does is the point.
    const asA = await getWorkoutSnapshot(userA, NOW);
    const offeredToA = asA.exerciseNames.map((row) => row.id);
    expect(offeredToA.some((id) => id === customId || id === inspiredId)).toBe(true);

    const asB = await getWorkoutSnapshot(userB, NOW);
    const names = asB.exerciseNames.map((row) => row.id);
    expect(names).not.toContain(customId);
    expect(names).not.toContain(inspiredId);
    expect(asB.exerciseNames.map((row) => row.name)).not.toContain(CUSTOM_NAME);
  });

  it("keeps another user's exercise out of the progress picker", async () => {
    const plan = await seedPlan({ userId: userB, catalog });
    const day = plan.dayIdByOffset[0];
    if (day === undefined) throw new Error("fixture plan has no day");

    await seedSessionWithSets({
      userId: userB,
      cycleId: plan.cycleId,
      workoutDayId: day,
      exerciseId: customId,
      status: "completed",
      completedSets: 3,
    });

    expect(
      (await readLoggedExercises(userB)).exercises.map((row) => row.id),
    ).not.toContain(customId);
  });
});

describe("aliases an inspiration link teaches", () => {
  const LINKED_NAME = "Wombat Glide Unique";
  const LINKED_QUERY = "Wombat Glide";

  async function linkToCatalog(userId: string): Promise<string> {
    const catalogId = catalog.idByIndex[0];
    if (catalogId === undefined) throw new Error("fixture catalog is empty");
    const entry = await inboxEntry(userId, {
      title: userId === userA ? A_CLIP_TITLE : B_CLIP_TITLE,
      url: null,
      proposedName: LINKED_NAME,
    });
    const linked = await decideCandidate(
      userId,
      entry.candidateId,
      { outcome: "link", exerciseId: catalogId },
      NO_MODEL,
    );
    if (!linked.ok) throw new Error("link fixture refused");
    return catalogId;
  }

  async function aliasesSeenBy(viewerId: string, exerciseId: string) {
    const snapshot = await findMatchingCatalog(viewerId);
    return snapshot.find((row) => row.id === exerciseId)?.aliases ?? [];
  }

  it("keeps the name one user gave a clip off a shared exercise for everyone else", async () => {
    const catalogId = await linkToCatalog(userA);
    const catalogSlug = await slugOf(catalogId);

    const asA = await findExerciseBySlug(catalogSlug, userA);
    expect(asA?.aliases).toContain(LINKED_NAME);
    const asB = await findExerciseBySlug(catalogSlug, userB);
    expect(asB).not.toBeNull();
    expect(asB?.aliases).not.toContain(LINKED_NAME);

    const searchA = await listExercises(listParams({ q: LINKED_QUERY }), userA);
    expect(searchA.rows.map((row) => row.id)).toEqual([catalogId]);
    const searchB = await listExercises(listParams({ q: LINKED_QUERY }), userB);
    expect(searchB.totalCount).toBe(0);

    expect(await aliasesSeenBy(userA, catalogId)).toContain("wombat-glide-unique");
    expect(await aliasesSeenBy(userB, catalogId)).not.toContain("wombat-glide-unique");
  });

  it("lets two users each own the same words on the same exercise", async () => {
    const catalogId = await linkToCatalog(userA);
    await linkToCatalog(userB);

    const owners = await db
      .select({ ownerId: exerciseAliases.ownerId })
      .from(exerciseAliases)
      .where(
        and(
          eq(exerciseAliases.exerciseId, catalogId),
          eq(exerciseAliases.normalizedAlias, "wombat-glide-unique"),
        ),
      );
    expect(owners.map((row) => row.ownerId).sort()).toEqual([userA, userB].sort());

    expect(await aliasesSeenBy(userB, catalogId)).toContain("wombat-glide-unique");
  });

  it("goes with the user who owns it", async () => {
    const catalogId = await linkToCatalog(userA);
    await db.delete(users).where(eq(users.id, userA));

    const left = await db
      .select({ id: exerciseAliases.id })
      .from(exerciseAliases)
      .where(
        and(
          eq(exerciseAliases.exerciseId, catalogId),
          eq(exerciseAliases.normalizedAlias, "wombat-glide-unique"),
        ),
      );
    expect(left).toEqual([]);
  });
});

describe("deleting a user", () => {
  it("takes their private exercises with them instead of making them built-in", async () => {
    await db.delete(users).where(eq(users.id, userA));

    const remaining = await db
      .select({ id: exercises.id })
      .from(exercises)
      .where(inArray(exercises.id, [customId, inspiredId]));
    expect(remaining).toEqual([]);

    const sources = await db
      .select({ id: exerciseSources.id })
      .from(exerciseSources)
      .where(eq(exerciseSources.ownerId, userA));
    expect(sources).toEqual([]);

    expect((await db.select({ id: exercises.id }).from(exercises)).length).toBe(
      catalog.idByIndex.length,
    );
  });

  it("deletes their own plans, logs and records on their private exercise together", async () => {
    // Cascades from the user reach the exercise and the history that names it
    // in whichever order Postgres walks them; the exercise foreign keys are
    // deferred to commit so that order cannot refuse the delete.
    const plan = await seedPlan({ userId: userA, catalog });
    const first = plan.planned[0];
    if (first === undefined) throw new Error("fixture plan has no exercise");
    await db
      .update(plannedExercises)
      .set({ exerciseId: customId })
      .where(eq(plannedExercises.id, first.id));

    const sessionId = await seedSessionWithSets({
      userId: userA,
      cycleId: plan.cycleId,
      workoutDayId: first.workoutDayId,
      exerciseId: customId,
      status: "completed",
      completedSets: 2,
    });
    const [set] = await db
      .select({ id: setLogs.id })
      .from(setLogs)
      .innerJoin(exerciseLogs, eq(exerciseLogs.id, setLogs.exerciseLogId))
      .where(eq(exerciseLogs.sessionId, sessionId))
      .limit(1);
    if (!set) throw new Error("fixture session has no set");
    await db.insert(estimated1rms).values({
      id: uuidv7(),
      userId: userA,
      exerciseId: customId,
      setLogId: set.id,
      formula: "epley",
      valueKg: "100.00",
    });
    await db.insert(personalRecords).values({
      id: uuidv7(),
      userId: userA,
      exerciseId: customId,
      category: "highest_load",
      value: "90.00",
      setLogId: set.id,
      achievedAt: NOW,
    });

    await db.delete(users).where(eq(users.id, userA));

    expect(
      await db.select({ id: users.id }).from(users).where(eq(users.id, userA)),
    ).toEqual([]);
    expect(
      await db
        .select({ id: exercises.id })
        .from(exercises)
        .where(eq(exercises.id, customId)),
    ).toEqual([]);
    expect(
      await db
        .select({ id: exerciseLogs.id })
        .from(exerciseLogs)
        .where(eq(exerciseLogs.exerciseId, customId)),
    ).toEqual([]);
    expect(
      await db
        .select({ id: personalRecords.id })
        .from(personalRecords)
        .where(eq(personalRecords.exerciseId, customId)),
    ).toEqual([]);
  });

  it("is refused while another user's plan still names their private exercise", async () => {
    // Only a manual edit or an old bug could leave this row; the audit script
    // looks for it before deploy. The deferred check still refuses at commit.
    const plan = await seedPlan({ userId: userB, catalog });
    const first = plan.planned[0];
    if (first === undefined) throw new Error("fixture plan has no exercise");
    await db
      .update(plannedExercises)
      .set({ exerciseId: customId })
      .where(eq(plannedExercises.id, first.id));

    const refusal = await db
      .delete(users)
      .where(eq(users.id, userA))
      .then(() => null)
      .catch((error: unknown) => error);
    expect(hasSqlState(refusal, FOREIGN_KEY_VIOLATION)).toBe(true);

    expect(
      await db.select({ id: users.id }).from(users).where(eq(users.id, userA)),
    ).toEqual([{ id: userA }]);
    expect(
      await db
        .select({ id: exercises.id })
        .from(exercises)
        .where(eq(exercises.id, customId)),
    ).toEqual([{ id: customId }]);
  });
});
