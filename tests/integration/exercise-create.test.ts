import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { db, pool } from "@/server/db/client";
import {
  exerciseEquipment,
  exerciseMuscles,
  exerciseSources,
  exercises,
  users,
} from "@/server/db/schema";
import {
  createCustomExercise,
  findExerciseBySlug,
  USER_SOURCE_NAME,
} from "@/server/repositories/exercises";
import {
  EQUIPMENT_ITEMS,
  MUSCLE_GROUPS,
  resetCatalog,
  seedCatalog,
} from "../fixtures/exercise-catalog";

/**
 * The create-custom-exercise write.
 *
 * The claim that matters most here is `created_by`. It is what the importer's
 * conflict guard keys on, so an exercise saved without it is not merely
 * mislabelled — the next catalog import treats the row as its own and overwrites
 * whatever the user typed. Nothing in the type system prevents that; this test
 * is the thing that does.
 */

const MUSCLE = MUSCLE_GROUPS[0];
const OTHER_MUSCLE = MUSCLE_GROUPS[1];
const KIT = EQUIPMENT_ITEMS[0];

let userId: string;

beforeEach(async () => {
  await resetCatalog();
  await db.delete(users);
  await seedCatalog();

  userId = uuidv7();
  await db.insert(users).values({
    id: userId,
    username: "exercise-create-1",
    displayName: "Custom Author",
  });
});

afterAll(async () => {
  await resetCatalog();
  await db.delete(users);
  await pool.end();
});

describe("createCustomExercise", () => {
  it("stores the assisted flag for a strength exercise and defaults it off", async () => {
    const assisted = await createCustomExercise({
      name: "Band Assisted Dip",
      modality: "strength",
      muscleSlugs: [MUSCLE.slug],
      equipmentSlugs: [],
      assisted: true,
      createdBy: userId,
    });
    const plain = await createCustomExercise({
      name: "Plain Dip",
      modality: "bodyweight",
      muscleSlugs: [MUSCLE.slug],
      equipmentSlugs: [],
      createdBy: userId,
    });
    if (!assisted.ok || !plain.ok) throw new Error("create failed");

    const rows = await db
      .select({ slug: exercises.slug, assisted: exercises.assisted })
      .from(exercises)
      .where(eq(exercises.createdBy, userId));
    expect(Object.fromEntries(rows.map((row) => [row.slug, row.assisted]))).toEqual({
      [assisted.slug]: true,
      [plain.slug]: false,
    });
  });

  it("records the author, without which an import would overwrite the row", async () => {
    const created = await createCustomExercise({
      name: "Sled Push Intervals",
      modality: "cardio",
      muscleSlugs: [MUSCLE.slug],
      equipmentSlugs: [],
      createdBy: userId,
    });

    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const [row] = await db
      .select({ createdBy: exercises.createdBy, modality: exercises.modality })
      .from(exercises)
      .where(eq(exercises.slug, created.slug));

    expect(row?.createdBy).toBe(userId);
    // The catalog's importer can never produce this modality, which is the
    // whole reason the form exists: without it there is no timed, distance or
    // cardio exercise in the catalog for the logger to log.
    expect(row?.modality).toBe("cardio");
  });

  it("attaches the row to a kind='user' provenance source", async () => {
    const created = await createCustomExercise({
      name: "Farmer Carry Down The Hall",
      modality: "distance",
      muscleSlugs: [MUSCLE.slug],
      equipmentSlugs: [KIT.slug],
      createdBy: userId,
    });

    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const detail = await findExerciseBySlug(created.slug, userId);
    expect(detail?.source?.name).toBe(USER_SOURCE_NAME);

    const [source] = await db
      .select({ kind: exerciseSources.kind })
      .from(exerciseSources)
      .where(eq(exerciseSources.name, USER_SOURCE_NAME));

    expect(source?.kind).toBe("user");
  });

  it("reuses the one user source rather than creating a row per exercise", async () => {
    await createCustomExercise({
      name: "First Custom Move",
      modality: "timed",
      muscleSlugs: [MUSCLE.slug],
      equipmentSlugs: [],
      createdBy: userId,
    });
    await createCustomExercise({
      name: "Second Custom Move",
      modality: "timed",
      muscleSlugs: [MUSCLE.slug],
      equipmentSlugs: [],
      createdBy: userId,
    });

    const sources = await db
      .select({ id: exerciseSources.id })
      .from(exerciseSources)
      .where(eq(exerciseSources.kind, "user"));

    expect(sources).toHaveLength(1);
  });

  it("uses a nonempty deterministic fallback slug for punctuation and non-Latin names", async () => {
    for (const name of ["!!!", "動作"] as const) {
      const first = await createCustomExercise({
        name,
        modality: "timed",
        muscleSlugs: [MUSCLE.slug],
        equipmentSlugs: [],
        createdBy: userId,
      });

      expect(first.ok).toBe(true);
      if (!first.ok) continue;
      expect(first.slug).not.toBe("");

      const duplicate = await createCustomExercise({
        name,
        modality: "timed",
        muscleSlugs: [MUSCLE.slug],
        equipmentSlugs: [],
        createdBy: userId,
      });

      expect(duplicate.ok).toBe(false);
      expect(duplicate.slug).toBe(first.slug);
    }
  });

  it("leaves one global user source after distinct first creates race", async () => {
    const otherUserId = uuidv7();
    await db.insert(users).values({
      id: otherUserId,
      username: "exercise-create-2",
      displayName: "Other Custom Author",
    });

    const inputs = [
      ["Concurrent Custom One", userId],
      ["Concurrent Custom Two", otherUserId],
      ["Concurrent Custom Three", userId],
      ["Concurrent Custom Four", otherUserId],
    ] as const;

    const outcomes = await Promise.all(
      inputs.map(([name, createdBy]) =>
        createCustomExercise({
          name,
          modality: "timed",
          muscleSlugs: [MUSCLE.slug],
          equipmentSlugs: [],
          createdBy,
        }),
      ),
    );

    expect(outcomes.every((outcome) => outcome.ok)).toBe(true);

    const sources = await db
      .select({ id: exerciseSources.id })
      .from(exerciseSources)
      .where(eq(exerciseSources.kind, "user"));
    expect(sources).toHaveLength(1);

    const createdIds = new Set(
      outcomes.flatMap((outcome) => (outcome.ok ? [outcome.id] : [])),
    );
    const createdRows = (await db.select().from(exercises)).filter((row) =>
      createdIds.has(row.id),
    );
    expect(new Set(createdRows.map((row) => row.sourceId))).toEqual(
      new Set([sources[0]?.id]),
    );
  });

  it("waits on the user-source lock before reading the source", async () => {
    // Another transaction holds the lock; the create must queue behind it
    // rather than race to insert the source row.
    const holder = await pool.connect();
    try {
      await holder.query("begin");
      await holder.query("select pg_advisory_xact_lock(1129924169, 1431520594)");

      const create = createCustomExercise({
        name: "Queued Custom",
        modality: "timed",
        muscleSlugs: [MUSCLE.slug],
        equipmentSlugs: [],
        createdBy: userId,
      });

      let waiting = 0;
      for (let attempt = 0; attempt < 100 && waiting === 0; attempt += 1) {
        // Waiters on this lock only: the two-key form is (classid, objid)
        // with objsubid 2.
        const { rows } = await holder.query<{ count: string }>(
          `select count(*) from pg_locks
           where locktype = 'advisory' and not granted and objsubid = 2
             and classid = 1129924169 and objid = 1431520594
             and database = (select oid from pg_database where datname = current_database())`,
        );
        waiting = Number(rows[0]?.count ?? 0);
        if (waiting === 0) await new Promise((settle) => setTimeout(settle, 20));
      }
      expect(waiting).toBe(1);

      await holder.query("commit");
      await expect(create).resolves.toMatchObject({ ok: true });
    } finally {
      await holder.query("rollback").catch(() => {});
      holder.release();
    }
  });

  it("links every selected muscle and equipment item", async () => {
    const created = await createCustomExercise({
      name: "Two Muscle Carry",
      modality: "distance",
      muscleSlugs: [MUSCLE.slug, OTHER_MUSCLE.slug],
      equipmentSlugs: [KIT.slug],
      createdBy: userId,
    });

    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const detail = await findExerciseBySlug(created.slug, userId);

    expect(detail?.muscles.map((muscle) => muscle.slug).sort()).toEqual(
      [MUSCLE.slug, OTHER_MUSCLE.slug].sort(),
    );
    expect(detail?.equipment.map((item) => item.slug)).toEqual([KIT.slug]);
  });

  it("reports a duplicate name instead of renaming it behind the user's back", async () => {
    const first = await createCustomExercise({
      name: "Wall Sit Hold",
      modality: "isometric",
      muscleSlugs: [MUSCLE.slug],
      equipmentSlugs: [],
      createdBy: userId,
    });
    expect(first.ok).toBe(true);

    const second = await createCustomExercise({
      // Different capitalisation and spacing, same slug — which is what the
      // unique index actually enforces.
      name: "  wall sit hold  ",
      modality: "isometric",
      muscleSlugs: [MUSCLE.slug],
      equipmentSlugs: [],
      createdBy: userId,
    });

    expect(second.ok).toBe(false);
    if (second.ok) return;
    expect(second.reason).toBe("slug_taken");

    // And exactly one row exists — a suffixed second row would be a silent
    // rename the user cannot find again.
    const rows = await db
      .select({ id: exercises.id })
      .from(exercises)
      .where(eq(exercises.slug, second.slug));
    expect(rows).toHaveLength(1);
  });

  it("answers a concurrent duplicate with a conflict, not a crash", async () => {
    // Both calls read before either writes, so both pass the pre-check and the
    // unique index becomes the arbiter. Without the caught constraint violation
    // the loser throws and the Route Handler answers 500 where the caller is
    // told to expect 409.
    const [first, second] = await Promise.all([
      createCustomExercise({
        name: "Simultaneous Sled Drag",
        modality: "distance",
        muscleSlugs: [MUSCLE.slug],
        equipmentSlugs: [],
        createdBy: userId,
      }),
      createCustomExercise({
        name: "Simultaneous Sled Drag",
        modality: "distance",
        muscleSlugs: [MUSCLE.slug],
        equipmentSlugs: [],
        createdBy: userId,
      }),
    ]);

    const outcomes = [first, second];
    expect(outcomes.filter((result) => result.ok)).toHaveLength(1);
    expect(
      outcomes.filter((result) => !result.ok && result.reason === "slug_taken"),
    ).toHaveLength(1);

    const rows = await db
      .select({ id: exercises.id })
      .from(exercises)
      .where(eq(exercises.name, "Simultaneous Sled Drag"));
    expect(rows).toHaveLength(1);
  });

  it("writes nothing at all when the muscle link fails", async () => {
    const before = await db.select({ id: exercises.id }).from(exercises);

    await expect(
      createCustomExercise({
        name: "Ghost Exercise",
        modality: "cardio",
        // A slug the taxonomy does not contain. The route rejects this before
        // reaching here, but the transaction is what guarantees a failure
        // cannot leave a muscle-less exercise behind — one that no muscle
        // filter would ever surface again.
        muscleSlugs: ["not-a-real-muscle"],
        equipmentSlugs: [],
        createdBy: userId,
      }),
    ).rejects.toThrow();

    const after = await db.select({ id: exercises.id }).from(exercises);
    expect(after).toHaveLength(before.length);

    const orphans = await db
      .select({ exerciseId: exerciseMuscles.exerciseId })
      .from(exerciseMuscles)
      .innerJoin(exercises, eq(exercises.id, exerciseMuscles.exerciseId))
      .where(eq(exercises.slug, "ghost-exercise"));
    expect(orphans).toHaveLength(0);

    const equipmentOrphans = await db
      .select({ exerciseId: exerciseEquipment.exerciseId })
      .from(exerciseEquipment)
      .innerJoin(exercises, eq(exercises.id, exerciseEquipment.exerciseId))
      .where(eq(exercises.slug, "ghost-exercise"));
    expect(equipmentOrphans).toHaveLength(0);
  });
});
