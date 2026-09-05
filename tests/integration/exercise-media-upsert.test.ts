import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";

import { db, pool } from "@/server/db/client";
import {
  equipment,
  exerciseEquipment,
  exerciseMedia,
  exerciseSources,
  exercises,
} from "@/server/db/schema";
import {
  DATASET_COMMIT,
  DATASET_NAME,
  fetchExerciseMedia,
  storagePathFor,
  type MediaDatabase,
} from "@/server/imports/exercise-media/fetch";
import type { DatasetRecord } from "@/server/imports/exercise-media/match";

/**
 * The media fetch against a real Postgres and a real filesystem.
 *
 * What is worth proving here is everything the pure matcher cannot: that a
 * second run does not duplicate rows in a table with no unique key to protect
 * it, that a file already on disk is not downloaded again, and that a failed
 * download leaves no row pointing at a file that is not there. The network is
 * stubbed — the licence position is that these bytes are fetched by an operator
 * onto their own machine, and a test suite is not an operator.
 */

const mediaDb = db as unknown as MediaDatabase;

const GIF_BYTES = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]);
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);

const BENCH: DatasetRecord = {
  id: "0001",
  name: "barbell bench press",
  equipment: "barbell",
  image: "images/0001-bench.jpg",
  gif_url: "videos/0001-bench.gif",
  attribution: "© Gym visual — https://gymvisual.com/",
};

let mediaRoot: string;

/** Records what was asked for, so "did it download again?" is answerable. */
function stubDownload(failing = new Set<string>()) {
  const asked: string[] = [];

  const download = async (url: string): Promise<Uint8Array> => {
    asked.push(url);
    if (failing.has(url)) throw new Error("HTTP 404");
    return url.endsWith(".gif") ? GIF_BYTES : JPEG_BYTES;
  };

  return { asked, download };
}

async function seedBenchPress(): Promise<string> {
  const [exercise] = await db
    .insert(exercises)
    .values({
      name: "Barbell Bench Press",
      slug: "barbell-bench-press",
      modality: "strength",
    })
    .returning({ id: exercises.id });

  if (!exercise) throw new Error("could not seed the exercise");

  const [barbell] = await db
    .insert(equipment)
    .values({ name: "Barbell", slug: "barbell" })
    .returning({ id: equipment.id });

  if (!barbell) throw new Error("could not seed the equipment");

  await db
    .insert(exerciseEquipment)
    .values({ exerciseId: exercise.id, equipmentId: barbell.id, role: "primary" });

  return exercise.id;
}

async function mediaRowsFor(exerciseId: string) {
  return db
    .select({
      kind: exerciseMedia.kind,
      storagePath: exerciseMedia.storagePath,
      mime: exerciseMedia.mime,
      license: exerciseMedia.license,
      attribution: exerciseMedia.attribution,
      sourceId: exerciseMedia.sourceId,
      position: exerciseMedia.position,
    })
    .from(exerciseMedia)
    .where(eq(exerciseMedia.exerciseId, exerciseId));
}

async function reset(): Promise<void> {
  await db.delete(exerciseMedia);
  await db.delete(exerciseEquipment);
  await db.delete(exercises);
  await db.delete(equipment);
  await db.delete(exerciseSources);
}

beforeEach(async () => {
  await reset();
  mediaRoot = await mkdtemp(join(tmpdir(), "cyclefit-media-"));
});

afterEach(async () => {
  await rm(mediaRoot, { recursive: true, force: true });
});

afterAll(async () => {
  await reset();
  await pool.end();
});

describe("fetchExerciseMedia", () => {
  it("writes both files and both rows for a match", async () => {
    const exerciseId = await seedBenchPress();
    const { asked, download } = stubDownload();

    const outcome = await fetchExerciseMedia({
      db: mediaDb,
      mediaRoot,
      dryRun: false,
      download,
      loadDataset: () => Promise.resolve([BENCH]),
    });

    expect(outcome.downloaded).toBe(2);
    expect(outcome.mediaRowsWritten).toBe(2);
    expect(asked).toHaveLength(2);

    const rows = await mediaRowsFor(exerciseId);
    expect(rows).toHaveLength(2);

    const gif = rows.find((row) => row.kind === "gif");
    expect(gif?.storagePath).toBe(storagePathFor(exerciseId, BENCH.gif_url));
    expect(gif?.mime).toBe("image/gif");
    expect(gif?.position).toBe(2);
    // The obligation travels on the row, not in a constant the UI reads.
    expect(gif?.attribution).toContain("Gym visual");
    expect(gif?.license).toContain("gymvisual.com");

    const image = rows.find((row) => row.kind === "image");
    expect(image?.mime).toBe("image/jpeg");
    expect(image?.position).toBe(1);

    // The bytes really landed where the row says they did.
    const onDisk = await readFile(join(mediaRoot, gif?.storagePath ?? ""));
    expect(new Uint8Array(onDisk)).toEqual(GIF_BYTES);
  });

  it("registers the dataset once and points every row at it", async () => {
    await seedBenchPress();
    const { download } = stubDownload();

    await fetchExerciseMedia({
      db: mediaDb,
      mediaRoot,
      dryRun: false,
      download,
      loadDataset: () => Promise.resolve([BENCH]),
    });

    const sources = await db
      .select({
        id: exerciseSources.id,
        version: exerciseSources.version,
        kind: exerciseSources.kind,
      })
      .from(exerciseSources)
      .where(eq(exerciseSources.name, DATASET_NAME));

    expect(sources).toHaveLength(1);
    expect(sources[0]?.version).toBe(DATASET_COMMIT);
    expect(sources[0]?.kind).toBe("dataset");

    const rows = await db
      .select({ sourceId: exerciseMedia.sourceId })
      .from(exerciseMedia);
    expect(rows.every((row) => row.sourceId === sources[0]?.id)).toBe(true);
  });

  it("downloads nothing and writes no second row on a re-run", async () => {
    const exerciseId = await seedBenchPress();

    await fetchExerciseMedia({
      db: mediaDb,
      mediaRoot,
      dryRun: false,
      download: stubDownload().download,
      loadDataset: () => Promise.resolve([BENCH]),
    });

    const second = stubDownload();
    const outcome = await fetchExerciseMedia({
      db: mediaDb,
      mediaRoot,
      dryRun: false,
      download: second.download,
      loadDataset: () => Promise.resolve([BENCH]),
    });

    // Resumability is the whole point: an interrupted run is finished by
    // running it again, and a finished run costs nothing to repeat.
    expect(second.asked).toEqual([]);
    expect(outcome.downloaded).toBe(0);
    expect(outcome.skipped).toBe(2);

    // `exercise_media` has no unique key on (exercise, kind) — the workbook
    // writes several external_demo_url rows per exercise — so a second run
    // duplicating rows is a real possibility this guards against.
    expect(await mediaRowsFor(exerciseId)).toHaveLength(2);

    const sources = await db.select({ id: exerciseSources.id }).from(exerciseSources);
    expect(sources).toHaveLength(1);
  });

  it("writes no row for an exercise whose download failed", async () => {
    const exerciseId = await seedBenchPress();
    const gifUrl = `https://raw.githubusercontent.com/hasaneyldrm/exercises-dataset/${DATASET_COMMIT}/${BENCH.gif_url}`;
    const { download } = stubDownload(new Set([gifUrl]));

    const outcome = await fetchExerciseMedia({
      db: mediaDb,
      mediaRoot,
      dryRun: false,
      download,
      loadDataset: () => Promise.resolve([BENCH]),
    });

    expect(outcome.failed).toHaveLength(1);
    expect(outcome.mediaRowsWritten).toBe(0);

    // Both files or neither: a still with no animation behind it would render
    // as a demonstration that never moves, with no way to tell it is broken.
    expect(await mediaRowsFor(exerciseId)).toEqual([]);
  });

  it("touches neither disk nor the media table on a dry run", async () => {
    const exerciseId = await seedBenchPress();
    const { asked, download } = stubDownload();

    const outcome = await fetchExerciseMedia({
      db: mediaDb,
      mediaRoot,
      dryRun: true,
      download,
      loadDataset: () => Promise.resolve([BENCH]),
    });

    expect(outcome.report.matched).toHaveLength(1);
    expect(asked).toEqual([]);
    expect(await mediaRowsFor(exerciseId)).toEqual([]);
    expect(await db.select({ id: exerciseSources.id }).from(exerciseSources)).toEqual(
      [],
    );
  });

  it("leaves an exercise the dataset does not carry untouched", async () => {
    const [exercise] = await db
      .insert(exercises)
      .values({
        name: "Macebell 360",
        slug: "macebell-360",
        modality: "strength",
      })
      .returning({ id: exercises.id });

    const outcome = await fetchExerciseMedia({
      db: mediaDb,
      mediaRoot,
      dryRun: false,
      download: stubDownload().download,
      loadDataset: () => Promise.resolve([BENCH]),
    });

    expect(outcome.report.matched).toEqual([]);
    expect(await mediaRowsFor(exercise?.id ?? "")).toEqual([]);
  });
});
