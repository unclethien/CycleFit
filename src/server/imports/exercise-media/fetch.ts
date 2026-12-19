import { mkdir, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { and, eq, isNull, ne, or } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";

import type * as schema from "../../db/schema/index.ts";
import { contentTypeFor } from "../../media/serve.ts";
import {
  equipment,
  exerciseAliases,
  exerciseEquipment,
  exerciseMedia,
  exerciseSources,
  exercises,
} from "../../db/schema/index.ts";
import { LEGACY_ALIAS_SOURCE } from "../opengym/adoption-map.ts";
import {
  datasetFileSchema,
  matchExerciseMedia,
  type CatalogExercise,
  type DatasetRecord,
  type MatchReport,
  type MediaMatch,
} from "./match.ts";

/**
 * Fetch exercise media for matched exercises (docs/DATA_SOURCES.md).
 *
 * The licence is the design constraint, not a footnote. The media is © Gym
 * visual and this repository has no right to redistribute it, so nothing here
 * writes into the source tree, into an image layer, or anywhere but the
 * operator's own media volume. That is exactly openGym's posture and the reason
 * this is a script the operator runs rather than a build step.
 *
 * The database handle is injected for the same reason the workbook importer's
 * is: this runs under plain `node` from scripts/fetch-exercise-media.ts, where
 * importing the app's db client would pull in `server-only` and demand a full
 * app environment to move some files.
 */

export type MediaDatabase = NodePgDatabase<typeof schema>;

/** The dataset, pinned. Both halves are recorded on every row written. */
export const DATASET_COMMIT = "7455efae41b330c265e7cd4b78dfa848e7ce5ebd";
export const DATASET_REPO = "https://github.com/hasaneyldrm/exercises-dataset";
export const DATASET_NAME = "hasaneyldrm/exercises-dataset";
const RAW_BASE = `https://raw.githubusercontent.com/hasaneyldrm/exercises-dataset/${DATASET_COMMIT}`;

/**
 * The terms that travel with every file, stored per row.
 *
 * On the row rather than in a constant the UI reads, because the obligation is
 * per-image: a future second media source with different terms must not inherit
 * these. Within this source the terms are not versioned — a re-run rewrites
 * both fields on every row it touches, so the whole dataset always carries the
 * terms this binary was built with. That is the right default while there is
 * one source whose terms have not changed; the day they diverge, the terms have
 * to be captured at write time instead.
 */
export const MEDIA_LICENSE =
  "© Gym visual, used under gymvisual.com terms — see docs/DATA_SOURCES.md";
export const MEDIA_ATTRIBUTION = "© Gym visual — https://gymvisual.com/";

/** Enough of the commit to make a file name change when the dataset does. */
const SHA_PREFIX = DATASET_COMMIT.slice(0, 7);

export type FetchOutcome = {
  report: MatchReport;
  dryRun: boolean;
  /** Files written this run. */
  downloaded: number;
  /** Files already on disk from an earlier run. */
  skipped: number;
  failed: { exerciseName: string; url: string; reason: string }[];
  mediaRowsWritten: number;
};

export type FetchOptions = {
  db: MediaDatabase;
  /** `MEDIA_STORAGE_PATH`. Files land under `<root>/exercises/<exercise-id>/`. */
  mediaRoot: string;
  dryRun: boolean;
  concurrency?: number;
  /** Injected so tests never reach the network. */
  download?: (url: string) => Promise<Uint8Array>;
  /** Injected so tests never parse a 17 MB file. */
  loadDataset?: () => Promise<DatasetRecord[]>;
  log?: (line: string) => void;
};

/** Read the catalog rows matching needs, aliases and equipment included. */
export async function readCatalog(db: MediaDatabase): Promise<CatalogExercise[]> {
  const [rows, aliasRows, equipmentRows] = await Promise.all([
    db
      .select({ id: exercises.id, name: exercises.name })
      .from(exercises)
      .where(eq(exercises.active, true)),

    db
      .select({ exerciseId: exerciseAliases.exerciseId, alias: exerciseAliases.alias })
      .from(exerciseAliases)
      // Catalog aliases only; a user's own names stay out of media matching,
      // and so does an adopted row's old name, which describes the movement
      // the row used to be.
      .where(
        and(
          isNull(exerciseAliases.ownerId),
          or(
            isNull(exerciseAliases.source),
            ne(exerciseAliases.source, LEGACY_ALIAS_SOURCE),
          ),
        ),
      ),

    db
      .select({ exerciseId: exerciseEquipment.exerciseId, name: equipment.name })
      .from(exerciseEquipment)
      .innerJoin(equipment, eq(equipment.id, exerciseEquipment.equipmentId)),
  ]);

  const aliases = new Map<string, string[]>();
  for (const row of aliasRows) {
    const bucket = aliases.get(row.exerciseId);
    if (bucket) bucket.push(row.alias);
    else aliases.set(row.exerciseId, [row.alias]);
  }

  const gear = new Map<string, string[]>();
  for (const row of equipmentRows) {
    const bucket = gear.get(row.exerciseId);
    if (bucket) bucket.push(row.name);
    else gear.set(row.exerciseId, [row.name]);
  }

  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    aliases: aliases.get(row.id) ?? [],
    equipment: gear.get(row.id) ?? [],
  }));
}

async function loadDatasetOverHttp(): Promise<DatasetRecord[]> {
  const response = await fetch(`${RAW_BASE}/data/exercises.json`);
  if (!response.ok) {
    throw new Error(`Could not read the dataset (HTTP ${String(response.status)}).`);
  }
  return datasetFileSchema.parse(await response.json());
}

async function downloadOverHttp(url: string): Promise<Uint8Array> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${String(response.status)}`);
  return new Uint8Array(await response.arrayBuffer());
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/** `videos/0001-2gPfomN.gif` → `7455efa-0001-2gPfomN.gif`. */
export function storedFileName(datasetPath: string): string {
  const base = datasetPath.slice(datasetPath.lastIndexOf("/") + 1);
  return `${SHA_PREFIX}-${base}`;
}

/**
 * Where one match's files live, relative to the media root.
 *
 * Keyed by the CycleFit exercise id rather than the dataset's, so the serving
 * route can answer "the media for this exercise" without consulting the
 * dataset, and so removing an exercise takes its media directory with it.
 */
export function storagePathFor(exerciseId: string, datasetPath: string): string {
  return `exercises/${exerciseId}/${storedFileName(datasetPath)}`;
}

/** Run `worker` over `items`, at most `limit` in flight. */
async function inBatches<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;

  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = next++;
      const item = items[index];
      if (item === undefined) return;
      await worker(item);
    }
  });

  await Promise.all(runners);
}

/** The dataset's `exercise_sources` row, created once and reused after that. */
async function ensureSource(db: MediaDatabase): Promise<string> {
  const [existing] = await db
    .select({ id: exerciseSources.id })
    .from(exerciseSources)
    .where(
      and(eq(exerciseSources.name, DATASET_NAME), eq(exerciseSources.kind, "dataset")),
    )
    .limit(1);

  if (existing) {
    // A re-run at a newer commit must move the version forward, or the rows it
    // writes would claim provenance they do not have.
    await db
      .update(exerciseSources)
      .set({
        version: DATASET_COMMIT,
        url: DATASET_REPO,
        license: MEDIA_LICENSE,
        attribution: MEDIA_ATTRIBUTION,
      })
      .where(eq(exerciseSources.id, existing.id));
    return existing.id;
  }

  const [created] = await db
    .insert(exerciseSources)
    .values({
      name: DATASET_NAME,
      url: DATASET_REPO,
      version: DATASET_COMMIT,
      license: MEDIA_LICENSE,
      attribution: MEDIA_ATTRIBUTION,
      kind: "dataset",
    })
    .returning({ id: exerciseSources.id });

  if (!created) throw new Error("Could not register the dataset source row.");
  return created.id;
}

/**
 * One `exercise_media` row per kind per exercise, updated in place on a re-run.
 *
 * `exercise_media` has no unique key on (exercise, kind) — the workbook writes
 * several `external_demo_url` rows per exercise — so this reads before writing
 * rather than relying on a conflict target that does not exist.
 */
async function upsertMediaRow(
  db: MediaDatabase,
  values: {
    exerciseId: string;
    kind: "image" | "gif";
    storagePath: string;
    mime: string;
    sourceId: string;
    position: number;
  },
): Promise<void> {
  const [existing] = await db
    .select({ id: exerciseMedia.id })
    .from(exerciseMedia)
    .where(
      and(
        eq(exerciseMedia.exerciseId, values.exerciseId),
        eq(exerciseMedia.kind, values.kind),
        eq(exerciseMedia.sourceId, values.sourceId),
      ),
    )
    .limit(1);

  const row = {
    storagePath: values.storagePath,
    mime: values.mime,
    license: MEDIA_LICENSE,
    attribution: MEDIA_ATTRIBUTION,
    position: values.position,
  };

  if (existing) {
    await db.update(exerciseMedia).set(row).where(eq(exerciseMedia.id, existing.id));
    return;
  }

  await db.insert(exerciseMedia).values({
    exerciseId: values.exerciseId,
    kind: values.kind,
    sourceId: values.sourceId,
    ...row,
  });
}

/**
 * Match the catalog against the dataset and, unless this is a dry run, fetch
 * the media for every match.
 *
 * Resumable by construction: a file already on disk is not downloaded again and
 * a row already written is updated rather than duplicated, so an interrupted
 * run is finished by running it again.
 */
export async function fetchExerciseMedia(options: FetchOptions): Promise<FetchOutcome> {
  const log = options.log ?? (() => undefined);
  const download = options.download ?? downloadOverHttp;
  const loadDataset = options.loadDataset ?? loadDatasetOverHttp;

  log("Reading the catalog…");
  const catalog = await readCatalog(options.db);

  log("Reading the dataset…");
  const dataset = await loadDataset();

  const report = matchExerciseMedia(catalog, dataset);

  const outcome: FetchOutcome = {
    report,
    dryRun: options.dryRun,
    downloaded: 0,
    skipped: 0,
    failed: [],
    mediaRowsWritten: 0,
  };

  if (options.dryRun) return outcome;

  const sourceId = await ensureSource(options.db);

  // Files first, rows second, per match. A row pointing at a file that is not
  // there renders as a broken image; a file with no row is simply unused disk,
  // and the next run picks it up.
  const work: { match: MediaMatch; kind: "image" | "gif"; datasetPath: string }[] = [];
  for (const match of report.matched) {
    work.push({ match, kind: "image", datasetPath: match.record.image });
    work.push({ match, kind: "gif", datasetPath: match.record.gif_url });
  }

  const failedExercises = new Set<string>();

  await inBatches(work, options.concurrency ?? 8, async ({ match, datasetPath }) => {
    const destination = join(
      options.mediaRoot,
      storagePathFor(match.exerciseId, datasetPath),
    );

    if (await exists(destination)) {
      outcome.skipped += 1;
      return;
    }

    const url = `${RAW_BASE}/${datasetPath}`;

    try {
      const body = await download(url);
      await mkdir(dirname(destination), { recursive: true });
      await writeFile(destination, body);
      outcome.downloaded += 1;
    } catch (error) {
      failedExercises.add(match.exerciseId);
      outcome.failed.push({
        exerciseName: match.exerciseName,
        url,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  });

  for (const match of report.matched) {
    // Both files or neither. A half-fetched exercise would show an animation
    // that cannot be paused, or a still that never moves.
    if (failedExercises.has(match.exerciseId)) continue;

    const image = contentTypeFor(match.record.image);
    const gif = contentTypeFor(match.record.gif_url);
    if (image === null || gif === null) continue;

    await upsertMediaRow(options.db, {
      exerciseId: match.exerciseId,
      kind: "image",
      storagePath: storagePathFor(match.exerciseId, match.record.image),
      mime: image,
      sourceId,
      position: 1,
    });
    await upsertMediaRow(options.db, {
      exerciseId: match.exerciseId,
      kind: "gif",
      storagePath: storagePathFor(match.exerciseId, match.record.gif_url),
      mime: gif,
      sourceId,
      position: 2,
    });

    outcome.mediaRowsWritten += 2;
  }

  return outcome;
}
