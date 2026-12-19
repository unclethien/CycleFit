import { afterAll, describe, expect, it } from "vitest";
import { inArray, sql } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { db, pool } from "@/server/db/client";
import { exercises, users } from "@/server/db/schema";
import {
  holdMigrationStatement,
  holdMigrationUndoSlugs,
} from "../support/hold-exercises-migration";

/**
 * The migration that moves the catalog's true holds to isometric.
 *
 * The statement is read from the migration file and run inside a transaction
 * that is always rolled back, with its fixture rows, so what is proved is the
 * SQL that will be deployed and the shared test database is left exactly as it
 * was found.
 */

class Rollback extends Error {}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function inRolledBackTransaction(body: (tx: Tx) => Promise<void>): Promise<void> {
  await expect(
    db.transaction(async (tx) => {
      await body(tx);
      throw new Rollback();
    }),
  ).rejects.toBeInstanceOf(Rollback);
}

type Modality = (typeof exercises.$inferInsert)["modality"];

type Seed = {
  key: string;
  name: string;
  slug: string;
  modality: Modality;
  assisted?: boolean;
  custom?: boolean;
  /** The modality the row must have after the migration. */
  expected: Modality;
};

const SEEDS: Seed[] = [
  // Listed catalog rows: the only two that change.
  {
    key: "listedBodyweight",
    name: "Bodyweight Forearm Plank",
    slug: "bodyweight-forearm-plank",
    modality: "bodyweight",
    expected: "isometric",
  },
  {
    key: "listedStrength",
    name: "Single Arm Kettlebell Copenhagen Plank",
    slug: "single-arm-kettlebell-copenhagen-plank",
    modality: "strength",
    expected: "isometric",
  },
  // A person's own exercise, even one holding a listed slug, is theirs.
  {
    key: "customSameSlug",
    name: "Bodyweight Side Plank",
    slug: "bodyweight-side-plank",
    modality: "bodyweight",
    custom: true,
    expected: "bodyweight",
  },
  {
    key: "customOwnSlug",
    name: "Bodyweight Wall Sit",
    slug: "bodyweight-wall-sit-custom-fixture",
    modality: "bodyweight",
    custom: true,
    expected: "bodyweight",
  },
  // Lost its owner before migration 0030: created_by is null, but the slug is a
  // custom one, so it is not a catalog row.
  {
    key: "orphan",
    name: "Bodyweight Reverse Plank",
    slug: "bodyweight-reverse-plank-orphan-fixture",
    modality: "bodyweight",
    expected: "bodyweight",
  },
  // Assisted rows record help, not a hold.
  {
    key: "assisted",
    name: "Ring Plank",
    slug: "ring-plank",
    modality: "strength",
    assisted: true,
    expected: "strength",
  },
  // Some other type already: only bodyweight and strength rows move.
  {
    key: "otherType",
    name: "Parallette Plank",
    slug: "parallette-plank",
    modality: "timed",
    expected: "timed",
  },
  // Unlisted rows stay in reps, even when tagged or named like a hold.
  {
    key: "unlistedBodyweight",
    name: "Bodyweight Hollow Body Rock",
    slug: "bodyweight-hollow-body-rock",
    modality: "bodyweight",
    expected: "bodyweight",
  },
  {
    key: "unlistedStrength",
    name: "Slider Plank Jack",
    slug: "slider-plank-jack",
    modality: "strength",
    expected: "strength",
  },
];

async function seed(tx: Tx): Promise<Map<string, string>> {
  const ownerId = uuidv7();
  await tx
    .insert(users)
    .values({ id: ownerId, username: "hold-migration-owner", displayName: "Lifter" });

  const ids = new Map<string, string>();
  await tx.insert(exercises).values(
    SEEDS.map((row) => {
      const id = uuidv7();
      ids.set(row.key, id);
      return {
        id,
        name: row.name,
        slug: row.slug,
        modality: row.modality,
        assisted: row.assisted ?? false,
        createdBy: row.custom ? ownerId : null,
      };
    }),
  );
  return ids;
}

async function modalities(tx: Tx): Promise<Map<string, Modality>> {
  const rows = await tx
    .select({ id: exercises.id, modality: exercises.modality })
    .from(exercises);
  return new Map(rows.map((row) => [row.id, row.modality]));
}

afterAll(async () => {
  await pool.end();
});

describe("migration 0037", () => {
  it("moves exactly the listed catalog rows and leaves every other row alone", async () => {
    await inRolledBackTransaction(async (tx) => {
      const ids = await seed(tx);
      const before = await modalities(tx);

      const result = await tx.execute(sql.raw(holdMigrationStatement));
      expect(result.rowCount).toBe(2);

      const after = await modalities(tx);
      const changed = [...after]
        .filter(([id, modality]) => before.get(id) !== modality)
        .map(([id]) => id)
        .sort();

      expect(changed).toEqual(
        [ids.get("listedBodyweight"), ids.get("listedStrength")].sort(),
      );
      for (const row of SEEDS) {
        expect({ key: row.key, modality: after.get(ids.get(row.key) ?? "") }).toEqual({
          key: row.key,
          modality: row.expected,
        });
      }
    });
  });

  it("changes nothing on a second run", async () => {
    await inRolledBackTransaction(async (tx) => {
      await seed(tx);
      await tx.execute(sql.raw(holdMigrationStatement));
      const once = await modalities(tx);

      const again = await tx.execute(sql.raw(holdMigrationStatement));

      expect(again.rowCount).toBe(0);
      expect(await modalities(tx)).toEqual(once);
    });
  });

  it("is undone by the statements its header comment documents", async () => {
    const quoted = (slugs: string[]) => slugs.map((slug) => `'${slug}'`).join(", ");
    const undo = (previous: "bodyweight" | "strength") => `
      UPDATE exercises SET modality = '${previous}'
        WHERE created_by IS NULL AND modality = 'isometric'
          AND slug IN (${quoted(holdMigrationUndoSlugs(previous))})`;

    await inRolledBackTransaction(async (tx) => {
      const ids = await seed(tx);
      const before = await modalities(tx);

      await tx.execute(sql.raw(holdMigrationStatement));
      await tx.execute(sql.raw(undo("bodyweight")));
      await tx.execute(sql.raw(undo("strength")));

      expect(await modalities(tx)).toEqual(before);

      const listed = await tx
        .select({ modality: exercises.modality })
        .from(exercises)
        .where(
          inArray(exercises.id, [
            ids.get("listedBodyweight") ?? "",
            ids.get("listedStrength") ?? "",
          ]),
        );
      expect(listed.map((row) => row.modality).sort()).toEqual([
        "bodyweight",
        "strength",
      ]);
    });
  });
});
