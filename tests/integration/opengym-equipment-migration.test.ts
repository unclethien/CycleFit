import { readFileSync } from "node:fs";

import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, inArray, sql } from "drizzle-orm";
import { uuidv7 } from "uuidv7";

import { db, pool } from "@/server/db/client";
import { equipment, userEquipment, users } from "@/server/db/schema";
import { resetCatalog } from "../fixtures/exercise-catalog";
import { resetWorkouts } from "../fixtures/workout-plan";

/**
 * The migration that adds the machine equipment and gives it to the users whose
 * saved kit says they train in a gym that has it.
 *
 * Its data statements are read from the migration file and run inside a
 * transaction that is always rolled back, so what is proved is the SQL that
 * will be deployed and the shared test database is left as it was found. The
 * column it also adds is schema, which the migrated test database already has.
 */

const migrationStatements = readFileSync(
  new URL("../../drizzle/0038_opengym-equipment-and-instructions.sql", import.meta.url),
  "utf8",
)
  .split("--> statement-breakpoint")
  .map((statement) =>
    statement
      .split("\n")
      .filter((line) => !line.startsWith("--"))
      .join("\n")
      .trim(),
  )
  .filter((statement) => statement.length > 0);

const dataStatements = migrationStatements.filter(
  (statement) => !statement.startsWith("ALTER TABLE"),
);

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

async function migrate(tx: Tx): Promise<void> {
  for (const statement of dataStatements) await tx.execute(sql.raw(statement));
}

async function savedSlugs(tx: Tx, userId: string): Promise<string[]> {
  const rows = await tx
    .select({ slug: equipment.slug })
    .from(userEquipment)
    .innerJoin(equipment, eq(equipment.id, userEquipment.equipmentId))
    .where(eq(userEquipment.userId, userId));
  return rows.map((row) => row.slug).sort();
}

const KIT = [
  { slug: "cable", name: "Cable", category: "commercial-gym" },
  { slug: "barbell", name: "Barbell", category: "commercial-gym" },
  { slug: "dumbbell", name: "Dumbbell", category: "commercial-gym" },
  { slug: "bodyweight", name: "Bodyweight", category: "bodyweight" },
];

const ADDED = ["machine", "smith-machine", "stepmill", "ski-erg", "jump-rope"];

let kitIds: Map<string, string>;

async function seedUser(username: string, slugs: string[]): Promise<string> {
  const id = uuidv7();
  await db.insert(users).values({ id, username, displayName: "Lifter" });
  if (slugs.length > 0) {
    await db
      .insert(userEquipment)
      .values(slugs.map((slug) => ({ userId: id, equipmentId: kitIds.get(slug)! })));
  }
  return id;
}

beforeEach(async () => {
  await resetWorkouts();
  await db.delete(users);
  await resetCatalog();
  const inserted = await db
    .insert(equipment)
    .values(KIT)
    .returning({ id: equipment.id, slug: equipment.slug });
  kitIds = new Map(inserted.map((row) => [row.slug, row.id]));
});

afterAll(async () => {
  await resetWorkouts();
  await db.delete(users);
  await resetCatalog();
  await pool.end();
});

describe("the openGym equipment migration", () => {
  it("has the column, the equipment and the saved-kit statements and nothing else", () => {
    expect(migrationStatements).toHaveLength(4);
    expect(migrationStatements[0]).toBe(
      'ALTER TABLE "exercises" ADD COLUMN "instructions" text;',
    );
    expect(dataStatements).toHaveLength(3);
  });

  it("adds the four machine rows under the commercial-gym bucket and the jump rope under home-basic", async () => {
    await inRolledBackTransaction(async (tx) => {
      await migrate(tx);

      const rows = await tx
        .select({
          slug: equipment.slug,
          name: equipment.name,
          category: equipment.category,
        })
        .from(equipment)
        .where(inArray(equipment.slug, ADDED));
      expect(rows.sort((a, b) => a.slug.localeCompare(b.slug))).toEqual([
        { slug: "jump-rope", name: "Jump Rope", category: "home-basic" },
        { slug: "machine", name: "Machine", category: "commercial-gym" },
        { slug: "ski-erg", name: "SkiErg", category: "commercial-gym" },
        { slug: "smith-machine", name: "Smith Machine", category: "commercial-gym" },
        { slug: "stepmill", name: "Stepmill", category: "commercial-gym" },
      ]);
    });
  });

  it("files a row an import already wrote without a category, and leaves a curated one alone", async () => {
    await db.insert(equipment).values([
      { slug: "machine", name: "Machine", category: null },
      { slug: "ski-erg", name: "SkiErg", category: "specialty" },
    ]);

    await inRolledBackTransaction(async (tx) => {
      await migrate(tx);

      const rows = await tx
        .select({ slug: equipment.slug, category: equipment.category })
        .from(equipment)
        .where(inArray(equipment.slug, ["machine", "ski-erg"]));
      expect(Object.fromEntries(rows.map((row) => [row.slug, row.category]))).toEqual({
        machine: "commercial-gym",
        "ski-erg": "specialty",
      });
    });
  });

  it("gives machines and a Smith machine to a user with a cable stack or a barbell, and to no one else", async () => {
    const cable = await seedUser("cable-owner", ["cable", "dumbbell"]);
    const barbell = await seedUser("barbell-owner", ["barbell", "bodyweight"]);
    const both = await seedUser("both-owner", ["cable", "barbell"]);
    const dumbbells = await seedUser("dumbbell-owner", ["dumbbell", "bodyweight"]);
    const nothing = await seedUser("no-kit", []);

    await inRolledBackTransaction(async (tx) => {
      await migrate(tx);

      expect(await savedSlugs(tx, cable)).toEqual([
        "cable",
        "dumbbell",
        "machine",
        "smith-machine",
      ]);
      expect(await savedSlugs(tx, barbell)).toEqual([
        "barbell",
        "bodyweight",
        "machine",
        "smith-machine",
      ]);
      expect(await savedSlugs(tx, both)).toEqual([
        "barbell",
        "cable",
        "machine",
        "smith-machine",
      ]);
      expect(await savedSlugs(tx, dumbbells)).toEqual(["bodyweight", "dumbbell"]);
      expect(await savedSlugs(tx, nothing)).toEqual([]);
    });
  });

  it("changes nothing when it runs a second time", async () => {
    const cable = await seedUser("cable-owner", ["cable"]);

    await inRolledBackTransaction(async (tx) => {
      await migrate(tx);
      const once = await tx.select().from(equipment);
      const savedOnce = await savedSlugs(tx, cable);

      await migrate(tx);

      expect(await tx.select().from(equipment)).toEqual(once);
      expect(await savedSlugs(tx, cable)).toEqual(savedOnce);
    });
  });
});
