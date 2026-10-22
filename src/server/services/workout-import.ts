import "server-only";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";

import { uuidv7 } from "uuidv7";
import { z } from "zod";

import { matchCandidate, normalizeCandidate } from "@/domain/exercises/matching";
import type { CatalogExercise } from "@/domain/exercises/matching";
import {
  assistedWeightAnswerSchema,
  countsBalance,
  MAX_IMPORT_ROWS,
  WORKOUT_IMPORT_PAGE_SIZE,
  workoutImportFilterSchema,
  type AssistedWeightAnswer,
  type AssistedWeightDecision,
  type AssistedWeightQuestion,
  type DiscardWorkoutImportExpectation,
  type ImportMatch,
  type MappingDecision,
  type PendingName,
  type WorkoutImportFilter,
  type WorkoutImportRun,
  type WorkoutImportRunPage,
  type WorkoutImportUnit,
} from "@/lib/imports/contract";
import { setVariantFor } from "@/lib/workouts/modality";
import { db, type TransactionRunner } from "@/server/db/client";
import { env } from "@/server/env";
import { normalizeAlias } from "@/server/imports/exercise-database/normalize";
import {
  dataProblems,
  headerProblems,
  type ParsedWorkoutFile,
  type ParseProblemReason,
} from "@/server/imports/workouts/contract";
import { detectImporter } from "@/server/imports/workouts/registry";
import {
  createCustomExercise,
  findExerciseNamesByIds,
  findMatchingCatalog,
} from "@/server/repositories/exercises";
import { countKnownSlugs } from "@/server/repositories/taxonomy";
import {
  addWorkoutImportProgress,
  completeWorkoutImportRun,
  countRecordsByStatus,
  createWorkoutImportRun,
  deleteImportRun,
  failStaleImportRuns,
  findImportedSessionKeys,
  findImportTargetExercises,
  findNameMappings,
  findOwnedRun,
  findRunByHash,
  insertWorkoutRecords,
  isImportRunInProgress,
  listFailedRecords,
  listPendingRecords,
  listRunSessions,
  listRunSummaries,
  lockOwnedRun,
  markImportRunFailed,
  markRecordsImported,
  markRecordsSkipped,
  refreshImportStatistics,
  rememberNameMapping,
  sessionKey,
  setAssistedWeightAnswer,
  writeImportedSession,
  type FailedRecordRow,
  type ImportedExerciseInput,
  type ImportRunRow,
  type PendingRecordRow,
  type RunPosition,
  type RunSessionRow,
  type StatusCounts,
  type WorkoutRecordInsert,
} from "@/server/repositories/workout-imports";
import { lockOwnerRecords, refreshRecordsForSessions } from "@/server/services/records";

/**
 * A Strong export becoming this user's history (docs/WORKOUT_IMPORT.md,
 * PRODUCT_SPEC §26, §27 journey 36).
 *
 * The promise the whole feature is judged on is that no row disappears:
 * `rows_seen = rows_created + rows_skipped + rows_failed + pending` on every
 * run, and each of those numbers is a count of `workout_import_records` rows
 * rather than a tally the code keeps in a variable. A row is a set, a row
 * waiting for a name, a repeat of an earlier upload, or a row with a sentence
 * about why it is none of those — never absent.
 *
 * Whole workouts are committed in batches, each in a transaction of its own, and
 * the run row carries the progress. One transaction for the whole file would
 * hold the owner's records lock for as long as the file takes, and a finished
 * workout of the same person would wait behind it. A batch is never a part of a
 * workout, the records refresh runs inside it over every workout it wrote, and
 * the run is only marked completed, with the identity checked, after the last
 * one. An upload that fails between batches takes what it committed back out
 * (`abandonRun`), so a failure still leaves no half-imported fortnight; the one
 * case that cannot is a process killed mid-upload, whose run is marked failed
 * once it is old enough and whose file can then be sent again.
 *
 * Names are matched, never guessed. The exact and alias rungs of the same
 * ladder the inspiration inbox uses auto-map at 0.95 and above; anything less
 * confident waits for the person, and their answer is remembered so the next
 * export never asks twice.
 */

export type WorkoutImportDeps = {
  /** Injected so a test can pin the run's timestamps. */
  now?: () => Date;
};

export type StartWorkoutImportInput = {
  fileName: string;
  text: string;
  unit: WorkoutImportUnit;
  timeZone: string;
};

export type StartRefusal =
  "unknown_format" | "already_imported" | "empty" | "too_many_rows";

export type StartWorkoutImportResult =
  { ok: true; runId: string } | { ok: false; reason: StartRefusal };

export type MappingRefusal =
  "not_found" | "unknown_exercise" | "slug_taken" | "unknown_taxonomy" | "run_failed";

export type ResolveMappingResult =
  { ok: true; run: WorkoutImportRun } | { ok: false; reason: MappingRefusal };

export type AssistedWeightRefusal =
  "not_found" | "run_failed" | "unknown_name" | "answered_differently";

export type ResolveAssistedWeightResult =
  { ok: true; run: WorkoutImportRun } | { ok: false; reason: AssistedWeightRefusal };

/**
 * The score at which the ladder is allowed to answer for the person.
 *
 * Only the exact and alias rungs can reach it, and both are equality tests on
 * a normalized name — "Bench Press" is the row called Bench Press, and an
 * alias is a name the catalog already agreed to answer to. The fuzzy and
 * structured rungs are shown as suggestions and never applied: a wrong
 * auto-map writes somebody's bench press into their history as a leg press,
 * silently, and there is no screen that would ever show them.
 */
const AUTO_MAP_SCORE = 0.95;
const AUTO_MAP_RUNGS: ReadonlySet<string> = new Set(["exact", "alias"]);

/**
 * Sets written per transaction. A workout is never split, so a batch can run a
 * little over; what matters is that the owner's records lock is held for about
 * this much work at a time and not for the length of the file.
 */
const IMPORT_BATCH_SETS = 1_000;

/** A file at least this long gets its tables analysed when its run closes. */
const ANALYZE_AFTER_ROWS = 2_000;

/** Suggestions per pending name; more than this is a list nobody reads. */
const MATCHES_SHOWN = 5;

/** What each column can hold, so a wild number is reported and not stored. */
const BOUNDS = {
  loadKg: 9_999.99,
  distanceM: 999_999.99,
  rpe: 99.9,
  reps: 100_000,
  seconds: 2_147_483_647,
};

const PROBLEM_COPY: Record<ParseProblemReason, string> = {
  unparseable_date: "The date on this row could not be read.",
  missing_exercise: "This row names no exercise.",
  bad_number: "A number on this row could not be read.",
  unknown_column: "This column is not one the importer reads.",
  rest_timer: "This row is a rest-timer marker rather than a set.",
};

const OUT_OF_RANGE = "A measurement on this row is larger than the app can store.";
const DUPLICATE_COPY = "This workout was already imported by an earlier upload.";

/**
 * The identity, checked against the rows that were actually stored.
 *
 * Inside the transaction, so a run that lost a row rolls back instead of
 * reaching the screen as a plausible-looking summary. It is a promise about the
 * database rather than about a variable the code kept, which is why it counts
 * records rather than trusting the loop that wrote them.
 */
function assertBalanced(runId: string, rowsSeen: number, counts: StatusCounts): void {
  const accounted =
    counts.imported + counts.pending_mapping + counts.skipped_duplicate + counts.failed;

  if (accounted !== rowsSeen) {
    throw new Error(
      `Import ${runId} read ${String(rowsSeen)} rows and accounted for ` +
        `${String(accounted)}.`,
    );
  }
}

/**
 * A staged set, as it is stored in `raw_data` and read back from it.
 *
 * The verbatim cells sit under `cells`; the rest is what the importer made of
 * them. Storing both is what lets a name resolved days later be replayed
 * without the original file, which is the whole reason `raw_data` exists
 * (DATA_MODEL.md "Domain: imports").
 */
const stagedRowSchema = z.object({
  cells: z.record(z.string(), z.string()),
  session: z.object({
    startedAt: z.string(),
    title: z.string(),
    durationSeconds: z.number().nullable(),
    notes: z.string().nullable(),
  }),
  exercise: z.object({ name: z.string() }),
  set: z.object({
    order: z.number(),
    weightKg: z.number().nullable(),
    reps: z.number().nullable(),
    distanceM: z.number().nullable(),
    seconds: z.number().nullable(),
    rpe: z.number().nullable(),
    notes: z.string().nullable(),
    warmup: z.boolean(),
    dropSet: z.boolean(),
    unit: z.enum(["kg", "lb"]),
  }),
});

type StagedRow = z.infer<typeof stagedRowSchema>;

/** One row on its way to becoming a set, with the record that will explain it. */
type StagedSet = {
  recordId: string;
  rowNumber: number;
  row: StagedRow;
};

type StagedSession = {
  key: string;
  startedAt: Date;
  title: string;
  durationSeconds: number | null;
  notes: string | null;
  sets: StagedSet[];
};

type FailedRow = {
  recordId: string;
  rowNumber: number;
  rawData: unknown;
  exerciseNameRaw: string | null;
  error: string;
};

type Staged = { sessions: StagedSession[]; failed: FailedRow[] };

function withinBounds(row: StagedRow): boolean {
  const { set } = row;

  return (
    (set.weightKg === null || Math.abs(set.weightKg) <= BOUNDS.loadKg) &&
    (set.distanceM === null || Math.abs(set.distanceM) <= BOUNDS.distanceM) &&
    (set.rpe === null || (set.rpe >= 0 && set.rpe <= BOUNDS.rpe)) &&
    (set.reps === null || (set.reps >= 0 && set.reps <= BOUNDS.reps)) &&
    (set.seconds === null || (set.seconds >= 0 && set.seconds <= BOUNDS.seconds))
  );
}

/** The parsed file staged for writing, with out-of-range rows split off. */
function stageParsed(file: ParsedWorkoutFile, unit: WorkoutImportUnit): Staged {
  const sessions: StagedSession[] = [];
  const failed: FailedRow[] = [];

  for (const session of file.sessions) {
    const staged: StagedSession = {
      key: sessionKey(session.startedAt, session.title),
      startedAt: session.startedAt,
      title: session.title,
      durationSeconds: session.durationSeconds,
      notes: session.notes,
      sets: [],
    };

    for (const exercise of session.exercises) {
      for (const set of exercise.sets) {
        const row: StagedRow = {
          cells: set.raw,
          session: {
            startedAt: session.startedAt.toISOString(),
            title: session.title,
            durationSeconds: session.durationSeconds,
            notes: session.notes,
          },
          exercise: { name: exercise.name },
          set: {
            order: set.order,
            weightKg: set.weightKg,
            reps: set.reps,
            distanceM: set.distanceM,
            seconds: set.seconds,
            rpe: set.rpe,
            notes: set.notes,
            warmup: set.isWarmup,
            dropSet: set.isDropSet,
            unit,
          },
        };

        if (!withinBounds(row)) {
          failed.push({
            recordId: uuidv7(),
            rowNumber: set.row,
            rawData: row,
            exerciseNameRaw: exercise.name,
            error: OUT_OF_RANGE,
          });
          continue;
        }

        staged.sets.push({ recordId: uuidv7(), rowNumber: set.row, row });
      }
    }

    if (staged.sets.length > 0) sessions.push(staged);
  }

  for (const problem of dataProblems(file)) {
    failed.push({
      recordId: uuidv7(),
      rowNumber: problem.row,
      rawData: { cells: problem.raw, problem: problem.reason },
      exerciseNameRaw: null,
      error: PROBLEM_COPY[problem.reason],
    });
  }

  return { sessions, failed };
}

/** The waiting records regrouped into the sessions they came from. */
function stageRecords(
  records: readonly { id: string; rowNumber: number; rawData: unknown }[],
): StagedSession[] {
  const byKey = new Map<string, StagedSession>();

  for (const record of records) {
    const parsed = stagedRowSchema.safeParse(record.rawData);
    // A record written before this shape existed, or by hand: it stays
    // pending rather than being replayed from something unreadable.
    if (!parsed.success) continue;

    const startedAt = new Date(parsed.data.session.startedAt);
    if (Number.isNaN(startedAt.getTime())) continue;

    const key = sessionKey(startedAt, parsed.data.session.title);
    let staged = byKey.get(key);

    if (staged === undefined) {
      staged = {
        key,
        startedAt,
        title: parsed.data.session.title,
        durationSeconds: parsed.data.session.durationSeconds,
        notes: parsed.data.session.notes,
        sets: [],
      };
      byKey.set(key, staged);
    }

    staged.sets.push({
      recordId: record.id,
      rowNumber: record.rowNumber,
      row: parsed.data,
    });
  }

  for (const staged of byKey.values()) {
    staged.sets.sort((left, right) => left.rowNumber - right.rowNumber);
  }

  return [...byKey.values()];
}

type NameResolution =
  { kind: "mapped"; exerciseId: string } | { kind: "pending"; matches: ImportMatch[] };

/**
 * Each distinct name in the file, resolved or left waiting.
 *
 * The user's own `exercise_name_mappings` are consulted FIRST and win outright.
 * A person who has already said what "Row" means to them has answered the
 * question, and re-running the ladder over their answer would let a catalog
 * change quietly overrule them.
 */
function resolveNames(
  names: readonly string[],
  mappings: ReadonlyMap<string, string>,
  catalog: readonly CatalogExercise[],
): Map<string, NameResolution> {
  const resolutions = new Map<string, NameResolution>();
  const emptyTaxonomy = { muscles: [], equipment: [], movementPatterns: [] };

  for (const name of names) {
    const normalized = normalizeAlias(name);
    if (resolutions.has(normalized)) continue;

    const remembered = mappings.get(normalized);
    if (remembered !== undefined) {
      resolutions.set(normalized, { kind: "mapped", exerciseId: remembered });
      continue;
    }

    // Only the name is known: an export carries no muscles, no equipment and
    // no movement pattern, so the structured rung has nothing to score and the
    // taxonomy is never read.
    const results = matchCandidate(
      normalizeCandidate(
        {
          proposedName: name,
          movementPatternRaw: null,
          primaryMusclesRaw: [],
          secondaryMusclesRaw: [],
          equipmentRaw: [],
        },
        emptyTaxonomy,
      ),
      catalog,
      { vector: null },
    );

    const best = results.ranked[0];

    if (
      best !== undefined &&
      best.score >= AUTO_MAP_SCORE &&
      AUTO_MAP_RUNGS.has(best.rung)
    ) {
      resolutions.set(normalized, { kind: "mapped", exerciseId: best.exerciseId });
      continue;
    }

    resolutions.set(normalized, {
      kind: "pending",
      matches: results.ranked.slice(0, MATCHES_SHOWN).map((match) => ({
        exerciseId: match.exerciseId,
        // Filled in by the caller, which is the only place that reads names.
        name: "",
        rung: match.rung,
        score: match.score,
      })),
    });
  }

  return resolutions;
}

/**
 * How a run's weights are read, for the exercises where a weight is not a load.
 *
 * An assisted exercise records the help a band or machine gave
 * (`set_logs.assisted_load_kg`) and never a weight lifted, and Strong's sign
 * convention for such a number is not known, so the person says how to read it.
 * `exercises` is the assisted exercises the names resolved to (id to name);
 * `answers` is what the person has said so far, by normalized name.
 */
type AssistedContext = {
  exercises: ReadonlyMap<string, string>;
  answers: ReadonlyMap<string, AssistedWeightAnswer>;
};

const assistedReportSchema = z.object({
  assistedWeight: z.record(z.string(), assistedWeightAnswerSchema).nullish(),
});

/** The answers stored on the run, which is where a per-run answer is held. */
function assistedAnswersOf(report: unknown): Map<string, AssistedWeightAnswer> {
  const parsed = assistedReportSchema.safeParse(report);
  return new Map(
    Object.entries(parsed.success ? (parsed.data.assistedWeight ?? {}) : {}),
  );
}

/**
 * The assisted exercises among those the names resolved to.
 *
 * Decided by `setVariantFor`, the rule the logger and the history use, so an
 * exercise is asked about exactly when its sets would be assisted sets there.
 */
async function loadAssistedContext(
  handle: TransactionRunner,
  userId: string,
  resolutions: ReadonlyMap<string, NameResolution>,
  report: unknown,
): Promise<AssistedContext> {
  const ids = [...resolutions.values()].flatMap((resolution) =>
    resolution.kind === "mapped" ? [resolution.exerciseId] : [],
  );

  const found = await findImportTargetExercises(userId, ids, handle);
  const assisted = new Map(
    found
      .filter((exercise) => setVariantFor(exercise).kind === "assisted")
      .map((exercise) => [exercise.id, exercise.name] as const),
  );

  return { exercises: assisted, answers: assistedAnswersOf(report) };
}

/** A weight the file gave: zero and absent both mean no external weight at all. */
function hasWeight(weightKg: number | null): weightKg is number {
  return weightKg !== null && weightKg !== 0;
}

/**
 * The assisted exercise a name resolved to, or null for any other name.
 */
function assistedExerciseOf(
  resolution: NameResolution | undefined,
  assisted: AssistedContext,
): string | null {
  return resolution?.kind === "mapped" && assisted.exercises.has(resolution.exerciseId)
    ? resolution.exerciseId
    : null;
}

/**
 * The names still waiting for an answer about their weight.
 *
 * Read from the waiting records, so a name appears only while one of its sets
 * that carries a weight has not been written yet. Only the records of names
 * that resolved to an assisted exercise are parsed.
 */
function assistedQuestionsOf(
  records: readonly PendingRecordRow[],
  resolutions: ReadonlyMap<string, NameResolution>,
  assisted: AssistedContext,
): AssistedWeightQuestion[] {
  if (assisted.exercises.size === 0) return [];

  const questions = new Map<string, AssistedWeightQuestion>();

  for (const record of records) {
    if (record.exerciseNameRaw === null) continue;

    const normalized = normalizeAlias(record.exerciseNameRaw);
    if (assisted.answers.has(normalized)) continue;

    const exerciseId = assistedExerciseOf(resolutions.get(normalized), assisted);
    if (exerciseId === null) continue;

    const parsed = stagedRowSchema.safeParse(record.rawData);
    if (!parsed.success || !hasWeight(parsed.data.set.weightKg)) continue;

    const existing = questions.get(normalized);
    if (existing !== undefined) {
      existing.rows += 1;
      continue;
    }

    questions.set(normalized, {
      sourceName: record.exerciseNameRaw,
      slug: normalized,
      exerciseName: assisted.exercises.get(exerciseId) ?? "",
      rows: 1,
      sampleWeight: { kg: parsed.data.set.weightKg, unit: parsed.data.set.unit },
    });
  }

  return [...questions.values()];
}

function numericText(value: number | null): string | null {
  return value === null ? null : String(value);
}

/** The instant a session ended: its own duration, or its start when unstated. */
function completionOf(session: StagedSession): Date {
  const seconds = session.durationSeconds ?? 0;
  return new Date(session.startedAt.getTime() + seconds * 1000);
}

/**
 * A staged session as the writer's input, given resolved names.
 *
 * Sets are grouped by exercise in the order the exercise first appears, and
 * numbered by position within it — the export's own order, which is the order
 * they were performed in. Per-set notes are collected onto the exercise log,
 * which is where a note about a movement can be stored: `set_logs` has no note
 * column, and the verbatim note is in `raw_data` either way.
 */
function exercisesFor(
  session: StagedSession,
  resolutions: ReadonlyMap<string, NameResolution>,
  assisted: AssistedContext,
): ImportedExerciseInput[] | null {
  const byExercise = new Map<string, ImportedExerciseInput>();
  const notes = new Map<string, string[]>();

  for (const staged of session.sets) {
    const normalized = normalizeAlias(staged.row.exercise.name);
    const resolution = resolutions.get(normalized);

    // One unresolved name holds the WHOLE session back. A session written with
    // its unknown exercise missing would read as a workout the person did not
    // do, and there would be nothing left to add it to later.
    if (resolution === undefined || resolution.kind === "pending") return null;

    // The same hold, for a weight that cannot be written until the person has
    // said whether it is help or not a weight at all. A set with no weight has
    // nothing to read, so it never waits.
    const weightKg = staged.row.set.weightKg;
    const assistedExercise = assistedExerciseOf(resolution, assisted) !== null;
    const assistedWeight = assistedExercise && hasWeight(weightKg);
    const answer = assisted.answers.get(normalized);
    if (assistedWeight && answer === undefined) return null;

    let entry = byExercise.get(normalized);
    if (entry === undefined) {
      entry = { exerciseId: resolution.exerciseId, notes: null, sets: [] };
      byExercise.set(normalized, entry);
    }

    entry.sets.push({
      setNumber: entry.sets.length + 1,
      isWarmup: staged.row.set.warmup,
      // On an assisted exercise the number is never a load, whatever its size:
      // it is the help (its size, whatever the file's sign) or it is left out.
      loadKg: assistedExercise ? null : numericText(weightKg),
      assistedLoadKg:
        assistedWeight && answer === "help" ? numericText(Math.abs(weightKg)) : null,
      reps: staged.row.set.reps,
      durationSeconds: staged.row.set.seconds,
      distanceM: numericText(staged.row.set.distanceM),
      rpe: numericText(staged.row.set.rpe),
      entryUnit: staged.row.set.unit,
      recordId: staged.recordId,
    });

    const note = staged.row.set.notes;
    if (note !== null) {
      const collected = notes.get(normalized) ?? [];
      collected.push(`Set ${String(entry.sets.length)}: ${note}`);
      notes.set(normalized, collected);
    }
  }

  for (const [normalized, entry] of byExercise) {
    const collected = notes.get(normalized);
    if (collected !== undefined) entry.notes = collected.join("\n");
  }

  return [...byExercise.values()];
}

/**
 * Writes every staged session whose names are all resolved, and says what
 * became of each staged row.
 *
 * The records for the sessions it wrote carry the session and the set log; the
 * rest are reported back so the caller can insert or leave them
 * `pending_mapping`.
 */
async function writeResolvedSessions(
  tx: TransactionRunner,
  input: {
    userId: string;
    runId: string;
    timeZone: string;
    sessions: readonly StagedSession[];
    resolutions: ReadonlyMap<string, NameResolution>;
    assisted: AssistedContext;
    duplicateKeys: ReadonlySet<string>;
  },
): Promise<{
  written: {
    recordId: string;
    exerciseId: string;
    sessionId: string;
    setLogId: string;
  }[];
  duplicated: string[];
}> {
  const written: {
    recordId: string;
    exerciseId: string;
    sessionId: string;
    setLogId: string;
  }[] = [];
  const duplicated: string[] = [];
  const sessionIds: string[] = [];

  for (const session of input.sessions) {
    if (input.duplicateKeys.has(session.key)) {
      for (const staged of session.sets) duplicated.push(staged.recordId);
      continue;
    }

    const exercises = exercisesFor(session, input.resolutions, input.assisted);
    if (exercises === null) continue;

    const result = await writeImportedSession(tx, {
      userId: input.userId,
      importRunId: input.runId,
      startedAt: session.startedAt,
      completedAt: completionOf(session),
      timezone: input.timeZone,
      title: session.title,
      notes: session.notes,
      exercises,
    });
    sessionIds.push(result.sessionId);

    for (const exercise of exercises) {
      for (const set of exercise.sets) {
        const setLogId = result.setLogByRecord.get(set.recordId);
        if (setLogId === undefined) continue;

        written.push({
          recordId: set.recordId,
          exerciseId: exercise.exerciseId,
          sessionId: result.sessionId,
          setLogId,
        });
      }
    }
  }

  // In the same transaction as the sets, exactly as finishing a workout does:
  // an imported personal record and the set that set it commit together. Once
  // for every workout written, in the order they were written, which leaves
  // the rows a refresh after each workout would, without re-reading the
  // history thousands of times while the owner's finish waits on the lock.
  await refreshRecordsForSessions(tx, input.userId, sessionIds);

  return { written, duplicated };
}

/**
 * One upload.
 *
 * The refusals are the four the screen has different advice for: a format
 * nothing recognises, a file this person has already uploaded, a file with no
 * data rows, and one too large to be a training history.
 */
export async function startWorkoutImport(
  userId: string,
  input: StartWorkoutImportInput,
  deps: WorkoutImportDeps = {},
): Promise<StartWorkoutImportResult> {
  const now = deps.now ?? (() => new Date());

  const importer = detectImporter(input.text);
  if (importer === null) return { ok: false, reason: "unknown_format" };

  const fileHash = createHash("sha256").update(input.text, "utf8").digest("hex");

  // A run of this person's that stopped writing is failed here, which is what
  // lets its file be sent again instead of being refused as already imported.
  await failStaleImportRuns(userId, now());

  const repeat = await findRunByHash(userId, importer.id, fileHash);
  if (repeat !== undefined) return { ok: false, reason: "already_imported" };

  const parsed = importer.parse(input.text, {
    unit: input.unit,
    timeZone: input.timeZone,
  });

  if (parsed.rows === 0) return { ok: false, reason: "empty" };
  if (parsed.rows > MAX_IMPORT_ROWS) return { ok: false, reason: "too_many_rows" };

  const staged = stageParsed(parsed, input.unit);

  // Outside the transaction: the catalog and this user's answers are reads, and
  // holding a transaction open across them would keep it open for the length of
  // a full-catalog scan.
  const [catalog, mappings] = await Promise.all([
    findMatchingCatalog(userId),
    findNameMappings(userId),
  ]);

  const names = staged.sessions.flatMap((session) =>
    session.sets.map((set) => set.row.exercise.name),
  );
  const resolutions = resolveNames(names, mappings, catalog);

  // A fresh run has no answers: a name that resolved to an assisted exercise
  // and carries a weight holds its workouts until the person says how to read it.
  const assisted = await loadAssistedContext(db, userId, resolutions, null);

  const startedAt = now();

  const runId = await db.transaction((tx) =>
    createWorkoutImportRun(tx, {
      userId,
      sourceName: importer.id,
      fileHash,
      rowsSeen: parsed.rows,
      startedAt,
      report: {
        importer: importer.id,
        fileName: input.fileName,
        unit: input.unit,
        timeZone: input.timeZone,
        headerProblems: headerProblems(parsed).map((problem) => ({
          reason: problem.reason,
          raw: problem.raw,
        })),
      },
    }),
  );

  try {
    for (const batch of sessionBatches(staged.sessions)) {
      await writeBatch({
        userId,
        runId,
        timeZone: input.timeZone,
        batch,
        resolutions,
        assisted,
        now,
      });
    }

    await closeRun({
      userId,
      runId,
      rowsSeen: parsed.rows,
      failed: staged.failed,
      now,
    });
  } catch (error) {
    await abandonRun(userId, runId);
    throw error;
  }

  // A big file leaves the tables with statistics from before it, and the first
  // answer or discard of the run reads them in bulk.
  if (parsed.rows >= ANALYZE_AFTER_ROWS) await refreshImportStatistics();

  return { ok: true, runId };
}

/**
 * The staged workouts in file order, grouped so each group holds about
 * `IMPORT_BATCH_SETS` sets. A workout is never split: it is written whole or
 * not at all, and the records for its sets are only meaningful together.
 */
function* sessionBatches(
  sessions: readonly StagedSession[],
): Generator<StagedSession[]> {
  let batch: StagedSession[] = [];
  let sets = 0;

  for (const session of sessions) {
    batch.push(session);
    sets += session.sets.length;

    if (sets >= IMPORT_BATCH_SETS) {
      yield batch;
      batch = [];
      sets = 0;
    }
  }

  if (batch.length > 0) yield batch;
}

/**
 * One batch of workouts, written in a transaction of its own.
 *
 * The upload used to be a single transaction, which held the owner's records
 * lock for as long as the whole file took: a hundred thousand rows, with a
 * finished workout of the same person waiting behind it the entire time. Now the
 * lock is held for one batch, then released, and the run row shows how far it has
 * got. What a batch commits is whole workouts with their records and the run's
 * progress, so a failure between batches leaves nothing half written inside one.
 *
 * The run's lock comes first and the owner's records lock second, the order
 * every mutation of a run takes them in (WORKOUT_IMPORT.md "Concurrency"). A run
 * discarded since the last batch is found missing under its lock and the upload
 * stops rather than writing sessions for a run that is gone.
 */
async function writeBatch(input: {
  userId: string;
  runId: string;
  timeZone: string;
  batch: readonly StagedSession[];
  resolutions: ReadonlyMap<string, NameResolution>;
  assisted: AssistedContext;
  now: () => Date;
}): Promise<void> {
  const { userId, runId, batch, resolutions, assisted } = input;

  await db.transaction(async (tx) => {
    const run = await lockOwnedRun(tx, userId, runId);
    if (run === undefined) {
      throw new Error(`Import ${runId} was discarded while it was being written.`);
    }

    await lockOwnerRecords(tx, userId);

    // After the lock, so an overlapping upload by the same person that
    // committed a workout since the last batch is seen as the repeat it is.
    const duplicateKeys = await findImportedSessionKeys(
      tx,
      userId,
      runId,
      batch.map((session) => session.startedAt),
    );

    const { written, duplicated } = await writeResolvedSessions(tx, {
      userId,
      runId,
      timeZone: input.timeZone,
      sessions: batch,
      resolutions,
      assisted,
      duplicateKeys,
    });

    const records = recordsFor(batch, resolutions, written, duplicated);
    await insertWorkoutRecords(tx, runId, records);

    await addWorkoutImportProgress(tx, runId, {
      created: written.length,
      skipped: duplicated.length,
      at: input.now(),
    });
  });
}

/** What became of each staged set of a batch, as the record that explains it. */
function recordsFor(
  batch: readonly StagedSession[],
  resolutions: ReadonlyMap<string, NameResolution>,
  written: readonly {
    recordId: string;
    exerciseId: string;
    sessionId: string;
    setLogId: string;
  }[],
  duplicated: readonly string[],
): WorkoutRecordInsert[] {
  const writtenByRecord = new Map(written.map((row) => [row.recordId, row]));
  const duplicatedRecords = new Set(duplicated);
  const records: WorkoutRecordInsert[] = [];

  for (const session of batch) {
    for (const set of session.sets) {
      const outcome = writtenByRecord.get(set.recordId);
      const resolution = resolutions.get(normalizeAlias(set.row.exercise.name));

      if (outcome !== undefined) {
        records.push({
          id: set.recordId,
          rowNumber: set.rowNumber,
          rawData: set.row,
          status: "imported",
          exerciseNameRaw: set.row.exercise.name,
          exerciseId: outcome.exerciseId,
          sessionId: outcome.sessionId,
          setLogId: outcome.setLogId,
          error: null,
        });
        continue;
      }

      const exerciseId = resolution?.kind === "mapped" ? resolution.exerciseId : null;

      if (duplicatedRecords.has(set.recordId)) {
        records.push({
          id: set.recordId,
          rowNumber: set.rowNumber,
          rawData: set.row,
          status: "skipped_duplicate",
          exerciseNameRaw: set.row.exercise.name,
          exerciseId,
          sessionId: null,
          setLogId: null,
          error: DUPLICATE_COPY,
        });
        continue;
      }

      records.push({
        id: set.recordId,
        rowNumber: set.rowNumber,
        rawData: set.row,
        status: "pending_mapping",
        exerciseNameRaw: set.row.exercise.name,
        exerciseId,
        sessionId: null,
        setLogId: null,
        error: null,
      });
    }
  }

  return records;
}

/**
 * Records the rows that produced no set, checks the identity against what was
 * stored, and marks the run completed — in one transaction, so a run is only
 * ever `completed` when every row it read is accounted for.
 */
async function closeRun(input: {
  userId: string;
  runId: string;
  rowsSeen: number;
  failed: readonly FailedRow[];
  now: () => Date;
}): Promise<void> {
  const { runId } = input;

  await db.transaction(async (tx) => {
    const run = await lockOwnedRun(tx, input.userId, runId);
    if (run === undefined) {
      throw new Error(`Import ${runId} was discarded while it was being written.`);
    }

    await insertWorkoutRecords(
      tx,
      runId,
      input.failed.map((row) => ({
        id: row.recordId,
        rowNumber: row.rowNumber,
        rawData: row.rawData,
        status: "failed" as const,
        exerciseNameRaw: row.exerciseNameRaw,
        exerciseId: null,
        sessionId: null,
        setLogId: null,
        error: row.error,
      })),
    );

    const counts = await countRecordsByStatus(tx, runId);
    assertBalanced(runId, input.rowsSeen, counts);
    await completeWorkoutImportRun(tx, runId, { counts, completedAt: input.now() });
  });
}

/**
 * Puts the owner's history back as it was before an upload that failed between
 * batches: the sessions it already committed, its records and the run row go.
 *
 * Best effort and loud about it. If this fails too, the run is left marked
 * failed instead, so it neither blocks the file being sent again nor pretends to
 * be finished, and the original error is the one that reaches the caller.
 */
async function abandonRun(userId: string, runId: string): Promise<void> {
  try {
    await db.transaction(async (tx) => {
      const run = await lockOwnedRun(tx, userId, runId);
      if (run === undefined) return;
      await deleteImportRun(tx, userId, runId);
    });
  } catch (cleanup) {
    console.error(`Import ${runId} failed and could not be rolled back.`, cleanup);

    try {
      await markImportRunFailed(userId, runId, new Date());
    } catch (marking) {
      console.error(`Import ${runId} could not be marked failed either.`, marking);
    }
  }
}

/**
 * A run id as a route received it: anything else is the run that does not
 * exist, answered before the database sees it rather than as a driver error.
 */
function isRunId(runId: string): boolean {
  return z.uuid().safeParse(runId).success;
}

/** Everything a run's screen needs from its stored rows, read in one place. */
type RunState = {
  run: ImportRunRow;
  counts: StatusCounts;
  pending: PendingRecordRow[];
  failed: FailedRecordRow[];
  sessions: RunSessionRow[];
};

/**
 * The run's rows as the given handle sees them.
 *
 * On the pool the four reads run in parallel, each on its own connection. In a
 * transaction they run one after another: its one connection must not be handed
 * a query while another is in flight, which `pg` deprecates. A mutation reads
 * its own result back that way before it commits, so it answers with the state
 * it wrote rather than whatever came after.
 */
async function loadRunState(
  handle: TransactionRunner,
  run: ImportRunRow,
  mode: "pool" | "transaction",
): Promise<RunState> {
  if (mode === "pool") {
    const [counts, pending, failed, sessions] = await Promise.all([
      countRecordsByStatus(handle, run.id),
      listPendingRecords(handle, run.id),
      listFailedRecords(handle, run.id),
      listRunSessions(handle, run.id),
    ]);

    return { run, counts, pending, failed, sessions };
  }

  const counts = await countRecordsByStatus(handle, run.id);
  const pending = await listPendingRecords(handle, run.id);
  const failed = await listFailedRecords(handle, run.id);
  const sessions = await listRunSessions(handle, run.id);

  return { run, counts, pending, failed, sessions };
}

/**
 * A run as its screen reads it.
 *
 * Null for a run that is not this user's, which is the same answer a missing
 * one gives: telling the two apart would confirm that an id exists.
 */
export async function readWorkoutImport(
  userId: string,
  runId: string,
): Promise<WorkoutImportRun | null> {
  if (!isRunId(runId)) return null;

  const run = await findOwnedRun(userId, runId);
  if (run === undefined) return null;

  return presentRun(userId, await loadRunState(db, run, "pool"));
}

async function presentRun(userId: string, state: RunState): Promise<WorkoutImportRun> {
  const { run, counts, pending, failed, sessions } = state;

  // A failed run's waiting rows cannot be answered, so none are offered.
  const { pendingNames, pendingAssisted } =
    run.status === "failed"
      ? { pendingNames: [], pendingAssisted: [] }
      : await describeWaiting(userId, run, pending);

  const report = reportOf(run.report);

  return {
    id: run.id,
    fileName: report.fileName,
    status: run.status,
    startedAt: run.startedAt.toISOString(),
    counts: countsOf(run, counts),
    pendingNames,
    pendingAssisted,
    problems: failed.map((row) => ({
      row: row.rowNumber,
      reason: "failed",
      error: row.error ?? "This row produced no set.",
    })),
    sessions: sessions.map((session) => ({
      id: session.id,
      title: session.title,
      startedAt: session.startedAt.toISOString(),
      setCount: session.setCount,
    })),
  };
}

/**
 * What a run is waiting on: names to match, and weights to read.
 *
 * Every waiting name is resolved the way the writer resolves it, so the weight
 * question and what is written cannot disagree. A name not yet answered is a
 * name to match. An answered name whose row is waiting is waiting on a
 * different name of its workout, which a workout written whole makes common,
 * or on how its weight is read; asking about it again would be asking the
 * person the same question twice.
 */
async function describeWaiting(
  userId: string,
  run: ImportRunRow,
  pending: readonly PendingRecordRow[],
): Promise<{ pendingNames: PendingName[]; pendingAssisted: AssistedWeightQuestion[] }> {
  // Distinct names: a name repeated on every row of a large file resolves once.
  const names = [
    ...new Set(
      pending.flatMap((record) =>
        record.exerciseNameRaw === null ? [] : [record.exerciseNameRaw],
      ),
    ),
  ];
  if (names.length === 0) return { pendingNames: [], pendingAssisted: [] };

  const [catalog, mappings] = await Promise.all([
    findMatchingCatalog(userId),
    findNameMappings(userId),
  ]);

  const resolutions = resolveNames(names, mappings, catalog);
  const rowsByName = new Map<string, { sourceName: string; rows: number }>();

  for (const record of pending) {
    const raw = record.exerciseNameRaw;
    if (raw === null) continue;

    // Answered already: resolved when the file was read, or by the person since.
    // A name nobody answered is still asked even when it would now match by
    // itself (an exercise just created for it, a catalog change): nothing
    // writes its rows until a question about this run is answered.
    const normalized = normalizeAlias(raw);
    if (record.exerciseId !== null || mappings.has(normalized)) continue;

    const entry = rowsByName.get(normalized) ?? { sourceName: raw, rows: 0 };
    entry.rows += 1;
    rowsByName.set(normalized, entry);
  }

  const assisted = await loadAssistedContext(db, userId, resolutions, run.report);

  return {
    pendingNames: await describePendingNames(userId, rowsByName, resolutions),
    pendingAssisted: assistedQuestionsOf(pending, resolutions, assisted),
  };
}

/** The wire counts: the rows read, and what the stored records say became of them. */
function countsOf(run: { rowsSeen: number }, counts: StatusCounts) {
  return {
    rowsSeen: run.rowsSeen,
    imported: counts.imported,
    pending: counts.pending_mapping,
    skipped: counts.skipped_duplicate,
    failed: counts.failed,
  };
}

const reportSchema = z.object({ fileName: z.string().nullish() });

function reportOf(report: unknown): { fileName: string | null } {
  const parsed = reportSchema.safeParse(report);
  return { fileName: parsed.success ? (parsed.data.fileName ?? null) : null };
}

/** Each waiting name with the ladder's suggestions, named for the picker. */
async function describePendingNames(
  userId: string,
  rowsByName: ReadonlyMap<string, { sourceName: string; rows: number }>,
  resolutions: ReadonlyMap<string, NameResolution>,
): Promise<PendingName[]> {
  if (rowsByName.size === 0) return [];

  const suggested = [...rowsByName.keys()].flatMap((normalized) => {
    const resolution = resolutions.get(normalized);
    return resolution?.kind === "pending"
      ? resolution.matches.map((match) => match.exerciseId)
      : [];
  });

  const names = new Map(
    (await findExerciseNamesByIds([...new Set(suggested)], userId)).map((row) => [
      row.id,
      row.name,
    ]),
  );

  return [...rowsByName.entries()].map(([normalized, entry]) => {
    const resolution = resolutions.get(normalized);
    const matches =
      resolution?.kind === "pending"
        ? resolution.matches
            .map((match) => ({ ...match, name: names.get(match.exerciseId) ?? "" }))
            .filter((match) => match.name !== "")
        : [];

    return {
      sourceName: entry.sourceName,
      slug: normalized,
      rows: entry.rows,
      matches,
    };
  });
}

/**
 * One name answered.
 *
 * The answer is remembered before anything is written, so a second upload of
 * the same export never asks again — the mapping outlives the run it came
 * from. Then every session that was only waiting on this name is written, in
 * the same transaction.
 *
 * The transaction locks the run first (`lockOwnedRun`), then the owner's
 * records (`lockOwnerRecords`), and reads the waiting records only after it
 * holds both, so a replay of the same answer, a different answer for the same
 * run and a deletion of it are serialised: the second of two finds the first
 * one's sessions already written, and a mapping that queued behind a deletion
 * finds no run and answers not-found with nothing of it applied — not even the
 * remembered name. The answer it returns is read inside that transaction, so it
 * is the state this mapping committed.
 */
export async function resolveMapping(
  userId: string,
  runId: string,
  decision: MappingDecision,
): Promise<ResolveMappingResult> {
  if (!isRunId(runId)) return { ok: false, reason: "not_found" };

  // Checked before an exercise can be created for it: a foreign or missing run
  // must not leave a new library entry behind. The lock below re-checks it.
  const known = await findOwnedRun(userId, runId);
  if (known === undefined) return { ok: false, reason: "not_found" };

  // Still being written by its upload: its rows do not account for the file yet,
  // and answering a name now would close the run early. The upload's own
  // response is what hands the run to its screen.
  if (isImportRunInProgress(known, new Date()))
    return { ok: false, reason: "not_found" };

  // Died before it finished, whether marked failed yet or only gone quiet: it
  // holds records for the batches that committed and not for the rest of the
  // file, so no answer could make its rows add up. Discarding it is what is left.
  if (known.status !== "completed") return { ok: false, reason: "run_failed" };

  const normalized = normalizeAlias(decision.sourceName);
  if (normalized === "") return { ok: false, reason: "unknown_exercise" };

  let exerciseId: string;

  if ("exerciseId" in decision) {
    const [exercise] = await findExerciseNamesByIds([decision.exerciseId], userId);
    if (exercise === undefined) return { ok: false, reason: "unknown_exercise" };
    exerciseId = exercise.id;
  } else {
    // Checked before the write, the way `POST /api/exercises` checks it: the
    // writer links whatever slugs it recognises and ignores the rest, so a
    // mistyped muscle would otherwise create an exercise that belongs to no
    // region and never appears in the body map or the volume split.
    const unknown = await firstUnknownTaxonomy(decision.createNew);
    if (unknown !== null) return { ok: false, reason: "unknown_taxonomy" };

    // The custom-exercise writer, unchanged: one path by which an exercise a
    // person authored comes into being. It commits on its own, so an exercise
    // created here stays in the library even if the run is deleted before the
    // lock below is taken; it is the person's exercise either way.
    const created = await createCustomExercise({
      name: decision.createNew.name,
      modality: decision.createNew.modality,
      muscleSlugs: decision.createNew.muscleSlugs,
      equipmentSlugs: decision.createNew.equipmentSlugs,
      createdBy: userId,
    });

    if (!created.ok) return { ok: false, reason: "slug_taken" };
    exerciseId = created.id;
  }

  const catalog = await findMatchingCatalog(userId);

  const state = await db.transaction(async (tx) => {
    const run = await lockOwnedRun(tx, userId, runId);
    if (run === undefined) return null;

    // Second, after the run row and before anything it writes, so an answer on
    // another run of this person, an upload, a discard or a finish cannot
    // reach the same records in the opposite order.
    await lockOwnerRecords(tx, userId);

    await rememberNameMapping(tx, userId, normalized, exerciseId);

    return writeWaitingSessions(tx, { userId, run, catalog });
  });

  if (state === null) return { ok: false, reason: "not_found" };

  return { ok: true, run: await presentBalanced(userId, state) };
}

/**
 * One answer about how a name's weight is read.
 *
 * Asked only of a name that resolved to an assisted exercise and carries a
 * weight; the answer is held on the run (`report.assistedWeight`), not
 * remembered for the person, so the same name in another file asks again. It is
 * stored and every workout that was only waiting on it is written in one
 * transaction, locked in the order a name's answer takes (run, then the owner's
 * records), so it serialises against an answer to a name, a repeat of itself
 * and a discard exactly as they serialise against each other.
 *
 * A name that is not waiting on this answer is refused, except for a repeat of
 * the answer already given, which writes nothing more and returns the run. A
 * different answer to a name already answered is `answered_differently`: its earlier
 * workouts are written, and reading half a file one way and half the other would
 * be worse than saying no.
 */
export async function resolveAssistedWeight(
  userId: string,
  runId: string,
  decision: AssistedWeightDecision,
): Promise<ResolveAssistedWeightResult> {
  if (!isRunId(runId)) return { ok: false, reason: "not_found" };

  const known = await findOwnedRun(userId, runId);
  if (known === undefined) return { ok: false, reason: "not_found" };
  if (isImportRunInProgress(known, new Date()))
    return { ok: false, reason: "not_found" };
  if (known.status !== "completed") return { ok: false, reason: "run_failed" };

  const normalized = normalizeAlias(decision.sourceName);
  if (normalized === "") return { ok: false, reason: "unknown_name" };

  const catalog = await findMatchingCatalog(userId);

  const outcome = await db.transaction(async (tx) => {
    const run = await lockOwnedRun(tx, userId, runId);
    if (run === undefined) return { reason: "not_found" as const };

    await lockOwnerRecords(tx, userId);

    const given = assistedAnswersOf(run.report).get(normalized);

    if (given === undefined) {
      // Asked of the rows as they stand under the lock, so a name another tab
      // has just answered is not answered twice.
      const waiting = await listPendingRecords(tx, runId);
      const mappings = await findNameMappings(userId, tx);
      const resolutions = resolveNames(
        waiting.flatMap((record) =>
          record.exerciseNameRaw === null ? [] : [record.exerciseNameRaw],
        ),
        mappings,
        catalog,
      );
      const assisted = await loadAssistedContext(tx, userId, resolutions, run.report);

      const asked = assistedQuestionsOf(waiting, resolutions, assisted).some(
        (question) => question.slug === normalized,
      );
      if (!asked) return { reason: "unknown_name" as const };

      await setAssistedWeightAnswer(tx, runId, normalized, decision.answer);
    } else if (given !== decision.answer) {
      return { reason: "answered_differently" as const };
    }

    const stored = await findOwnedRun(userId, runId, tx);
    if (stored === undefined)
      throw new Error(`Import ${runId} vanished under its lock.`);

    return { state: await writeWaitingSessions(tx, { userId, run: stored, catalog }) };
  });

  if ("reason" in outcome) return { ok: false, reason: outcome.reason };

  return { ok: true, run: await presentBalanced(userId, outcome.state) };
}

/**
 * Writes every session that was only waiting on what has just been answered,
 * under the run's and the owner's locks, and reads the run back.
 *
 * Whatever is still unanswered stays pending, its records untouched. Marking
 * the records and the run's counts happen here too, with the identity checked,
 * so every answer ends in the same stored state a finished upload has.
 */
async function writeWaitingSessions(
  tx: TransactionRunner,
  input: {
    userId: string;
    run: ImportRunRow;
    catalog: readonly CatalogExercise[];
  },
): Promise<RunState> {
  const { userId, run, catalog } = input;
  const runId = run.id;

  const pending = await listPendingRecords(tx, runId);
  const sessions = stageRecords(pending);

  const mappings = await findNameMappings(userId, tx);
  const resolutions = resolveNames(
    sessions.flatMap((session) => session.sets.map((set) => set.row.exercise.name)),
    mappings,
    catalog,
  );
  const assisted = await loadAssistedContext(tx, userId, resolutions, run.report);

  const duplicateKeys = await findImportedSessionKeys(tx, userId, runId);

  const { written, duplicated } = await writeResolvedSessions(tx, {
    userId,
    runId,
    timeZone: timeZoneOf(run.report),
    sessions,
    resolutions,
    assisted,
    duplicateKeys,
  });

  await markRecordsImported(tx, written);
  await markRecordsSkipped(tx, duplicated, DUPLICATE_COPY);

  const counts = await countRecordsByStatus(tx, runId);
  assertBalanced(runId, run.rowsSeen, counts);
  await completeWorkoutImportRun(tx, runId, { counts, completedAt: new Date() });

  // Read back under the lock it still holds, so the answer carries the
  // counts and status this transaction just wrote onto the run.
  const updated = await findOwnedRun(userId, runId, tx);
  if (updated === undefined)
    throw new Error(`Import ${runId} vanished under its lock.`);

  return loadRunState(tx, updated, "transaction");
}

/**
 * The run as its screen reads it, after an answer, with the identity checked
 * against the stored rows rather than trusted: a resolution that lost a row is
 * a bug that must not reach the screen as a plausible-looking summary.
 */
async function presentBalanced(
  userId: string,
  state: RunState,
): Promise<WorkoutImportRun> {
  const refreshed = await presentRun(userId, state);

  if (!countsBalance(refreshed.counts)) {
    throw new Error(
      `Import ${state.run.id} no longer accounts for its rows (${refreshed.fileName ?? "upload"}).`,
    );
  }

  return refreshed;
}

/**
 * Names the first taxonomy whose selected slugs are not all real, if any.
 *
 * Two counts rather than two reads of the whole taxonomy: the answer needed is
 * "are all of these known", and a count that disagrees with the length of the
 * list is exactly that answer.
 */
async function firstUnknownTaxonomy(input: {
  muscleSlugs: readonly string[];
  equipmentSlugs: readonly string[];
}): Promise<"muscle" | "equipment" | null> {
  const checks = [
    { table: "muscles", label: "muscle", slugs: [...input.muscleSlugs] },
    { table: "equipment", label: "equipment", slugs: [...input.equipmentSlugs] },
  ] satisfies {
    table: "muscles" | "equipment";
    label: "muscle" | "equipment";
    slugs: string[];
  }[];

  const pending = checks.filter((check) => check.slugs.length > 0);
  const counts = await Promise.all(
    pending.map((check) => countKnownSlugs(check.table, check.slugs)),
  );

  for (const [index, check] of pending.entries()) {
    if ((counts[index] ?? 0) !== check.slugs.length) return check.label;
  }

  return null;
}

const timeZoneReportSchema = z.object({ timeZone: z.string().nullish() });

function timeZoneOf(report: unknown): string {
  const parsed = timeZoneReportSchema.safeParse(report);
  const stored = parsed.success ? parsed.data.timeZone : null;
  return stored == null || stored === "" ? "UTC" : stored;
}

export type DeleteWorkoutImportResult =
  { ok: true } | { ok: false; reason: "not_found" | "changed" };

/** The workouts and sets a run has written — the same pair the screen shows. */
async function writtenCounts(
  tx: TransactionRunner,
  runId: string,
): Promise<DiscardWorkoutImportExpectation> {
  const sessions = await listRunSessions(tx, runId);
  return {
    workouts: sessions.length,
    sets: sessions.reduce((total, session) => total + session.setCount, 0),
  };
}

/**
 * Discards a run: the sessions it created, its records and the run row, and
 * gives any personal record an imported set held back to the best set that
 * remains.
 *
 * Under the run's lock, taken first and re-checked for ownership, so it waits
 * for a mapping of the same run already in progress and then deletes the
 * sessions that mapping committed along with everything else. Then under the
 * owner's records lock, so a finish or another import of the same person is
 * either committed before the rebuild reads the history or waits for it.
 *
 * `expected` is what a discard confirmation showed before it was pressed —
 * the same workouts-and-sets pair `presentRun` gives the screen. Given, it is
 * checked against what this delete would actually remove, counted under both
 * locks so nothing committed between the read and this transaction is missed:
 * a mismatch means another tab answered a name or discarded the run first and
 * this delete would remove more, or less, than the person was told, so it
 * deletes nothing and answers `"changed"` instead. Omitted, the delete is
 * unconditional, exactly as it was before this check existed.
 */
export async function deleteWorkoutImport(
  userId: string,
  runId: string,
  expected: DiscardWorkoutImportExpectation | null = null,
): Promise<DeleteWorkoutImportResult> {
  if (!isRunId(runId)) return { ok: false, reason: "not_found" };

  return db.transaction(async (tx): Promise<DeleteWorkoutImportResult> => {
    const run = await lockOwnedRun(tx, userId, runId);
    if (run === undefined) return { ok: false, reason: "not_found" };

    // Discarding while its upload is still writing would take the sessions out
    // from under it; the upload stops at its next batch and answers an error.
    // Better to say the run is not in a state to be discarded yet.
    if (isImportRunInProgress(run, new Date())) return { ok: false, reason: "changed" };

    await lockOwnerRecords(tx, userId);

    if (expected !== null) {
      const actual = await writtenCounts(tx, runId);
      if (actual.workouts !== expected.workouts || actual.sets !== expected.sets) {
        return { ok: false, reason: "changed" };
      }
    }

    await deleteImportRun(tx, userId, runId);
    return { ok: true };
  });
}

export type ListWorkoutImportsResult =
  { ok: true; page: WorkoutImportRunPage } | { ok: false; reason: "invalid_cursor" };

/**
 * One page of the owner's runs, for finding an import again.
 *
 * This is import recovery rather than history paging: its purpose is that a
 * run left waiting on a name is still reachable however many uploads came
 * after it, which is why the cursor is a keyset position rather than an offset
 * a newer upload would shift. Read in one snapshot, so a page's counts and its
 * workouts describe the same moment.
 */
export async function listWorkoutImports(
  userId: string,
  input: { filter: WorkoutImportFilter; cursor?: string },
): Promise<ListWorkoutImportsResult> {
  let after: RunPosition | null = null;

  if (input.cursor !== undefined) {
    after = readCursor(userId, input.filter, input.cursor);
    if (after === null) return { ok: false, reason: "invalid_cursor" };
  }

  const rows = await db.transaction(
    (tx) =>
      listRunSummaries(tx, userId, {
        pendingOnly: input.filter === "pending",
        after,
        // One past the page says whether there is another, without a count.
        limit: WORKOUT_IMPORT_PAGE_SIZE + 1,
      }),
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );

  const page = rows.slice(0, WORKOUT_IMPORT_PAGE_SIZE);
  const last = page.at(-1);

  return {
    ok: true,
    page: {
      runs: page.map((row) => ({
        id: row.id,
        fileName: row.fileName,
        startedAt: row.startedAt.toISOString(),
        status: row.status,
        counts: countsOf(row, row.counts),
        workouts: row.workouts,
        sets: row.sets,
      })),
      nextCursor:
        rows.length > WORKOUT_IMPORT_PAGE_SIZE && last !== undefined
          ? writeCursor(userId, input.filter, last.position)
          : null,
    },
  };
}

/**
 * The discovery cursor: `base64url(json).base64url(hmac)`.
 *
 * The JSON is `{ f, t, i }` — the filter, the last run's `started_at` as
 * Postgres' microsecond UTC text, and its id. The HMAC is keyed with
 * `AUTH_SECRET` over a fixed label, the owner's id and the body, so a cursor
 * edited by hand, minted for another account or carried to the other filter
 * fails verification and is refused before anything reaches SQL. It is opaque
 * to the client and is not a credential: it names a position in the caller's
 * own list and the query is filtered by owner regardless. A cursor issued
 * before `AUTH_SECRET` is rotated is refused, and the list starts again.
 */
const CURSOR_LABEL = "cyclefit/workout-import-cursor/v1\n";
const MAX_CURSOR_LENGTH = 512;
const CURSOR_SHAPE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

const CURSOR_INSTANT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\.\d{6}Z$/;

const cursorBodySchema = z.strictObject({
  f: workoutImportFilterSchema,
  t: z.string().regex(CURSOR_INSTANT),
  i: z.uuid(),
});

/**
 * Whether a cursor's instant names a real UTC calendar moment.
 *
 * The shape alone admits the 30th of February, hour 24 and year 0, and
 * `Date.parse` accepts some of those too, while `timestamptz` refuses most of
 * them with a driver error and quietly rolls the rest forward. So the fields
 * are rebuilt as a date and must read back unchanged: anything that rolls over
 * into another day, month or year was not a position the server signed. Years run from 1, which is where the proleptic calendar Postgres
 * reads without an era starts.
 */
function isCalendarInstant(value: string): boolean {
  const match = CURSOR_INSTANT.exec(value);
  if (match === null) return false;

  const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  if (year < 1) return false;

  const rebuilt = new Date(0);
  // `setUTCFullYear`, not `Date.UTC`: the latter reads years 0-99 as 1900-1999.
  rebuilt.setUTCFullYear(year, month - 1, day);
  rebuilt.setUTCHours(hour, minute, second, 0);

  return (
    rebuilt.getUTCFullYear() === year &&
    rebuilt.getUTCMonth() === month - 1 &&
    rebuilt.getUTCDate() === day &&
    rebuilt.getUTCHours() === hour &&
    rebuilt.getUTCMinutes() === minute &&
    rebuilt.getUTCSeconds() === second
  );
}

function cursorSignature(userId: string, body: string): Buffer {
  return createHmac("sha256", env.AUTH_SECRET)
    .update(CURSOR_LABEL)
    .update(`${userId}\n`)
    .update(body)
    .digest();
}

function writeCursor(
  userId: string,
  filter: WorkoutImportFilter,
  position: RunPosition,
): string {
  const body = Buffer.from(
    JSON.stringify({ f: filter, t: position.startedAt, i: position.id }),
  ).toString("base64url");

  return `${body}.${cursorSignature(userId, body).toString("base64url")}`;
}

function readCursor(
  userId: string,
  filter: WorkoutImportFilter,
  cursor: string,
): RunPosition | null {
  if (cursor.length > MAX_CURSOR_LENGTH || !CURSOR_SHAPE.test(cursor)) return null;

  const [body, signature] = cursor.split(".");
  if (body === undefined || signature === undefined) return null;

  const received = Buffer.from(signature, "base64url");
  const expected = cursorSignature(userId, body);
  if (received.length !== expected.length || !timingSafeEqual(received, expected)) {
    return null;
  }

  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return null;
  }

  const parsed = cursorBodySchema.safeParse(decoded);
  if (!parsed.success || parsed.data.f !== filter) return null;

  // A cursor the server minted always holds a real instant, since Postgres
  // printed it; one that verifies and still does not is refused here rather
  // than handed to SQL.
  if (!isCalendarInstant(parsed.data.t)) return null;

  return { startedAt: parsed.data.t, id: parsed.data.i };
}
