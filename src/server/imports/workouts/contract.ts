import type { WorkoutImportUnit } from "@/lib/imports/contract";

/**
 * What a workout-history importer is (PRODUCT_SPEC §26).
 *
 * `detect` reads the header and says whether this format is the file's; `parse`
 * turns the file into sessions, the count of rows it saw and a problem per row
 * that produced no set. Neither ever throws on bad content: a lifter's export
 * carries years of rows written by several app versions, and one unreadable
 * date must cost that row rather than the file.
 *
 * The two halves of the promise "no row is silently dropped" live here: every
 * data row is either a set inside `sessions` or an entry in `problems`, and the
 * service writes one `workout_import_records` row for each. `rows` is the
 * denominator both sides are checked against.
 *
 * Pure and dependency-free, so each importer is unit-testable against a fixture
 * without a database.
 */

export type WorkoutParseOptions = {
  unit: WorkoutImportUnit;
  /**
   * The zone the file's wall-clock times belong to. Exports write local time
   * with no offset, so the same file read in two zones is two different
   * histories; the caller's profile zone is the only honest answer.
   */
  timeZone: string;
};

export const PARSE_PROBLEM_REASONS = [
  "unparseable_date",
  "missing_exercise",
  "bad_number",
  "unknown_column",
  /**
   * A rest-timer marker: a row whose set order is the app's own bookkeeping
   * rather than a performed set. Reported instead of imported, because the
   * seconds on it are how long the lifter rested and there is no set that was
   * done for that long.
   */
  "rest_timer",
] as const;

export type ParseProblemReason = (typeof PARSE_PROBLEM_REASONS)[number];

/**
 * The header's own number.
 *
 * A problem reported against it — an extra column this importer does not read —
 * describes the FILE rather than a row of data, so it is kept in the run's
 * report and never becomes a record. Everything above this row is a data row,
 * and every data row gets exactly one record.
 */
export const HEADER_ROW = 1;

export type ParseProblem = {
  /** The record's number in the file, the header being `HEADER_ROW`. */
  row: number;
  reason: ParseProblemReason;
  /** The row verbatim, by column name, so a record row can be replayed. */
  raw: Record<string, string>;
};

export type ParsedSet = {
  /** Position within its exercise, 1-based, in the order the file listed it. */
  order: number;
  weightKg: number | null;
  reps: number | null;
  distanceM: number | null;
  seconds: number | null;
  rpe: number | null;
  notes: string | null;
  /**
   * The unit this row's weight was read in: the file's own when the row states
   * one, the upload's choice otherwise. It is the set's entry unit.
   */
  unit: WorkoutImportUnit;
  /** A warm-up marker in the set-order column; kept out of records. */
  isWarmup: boolean;
  /** A drop-set marker: a working set, flagged so the row stays readable. */
  isDropSet: boolean;
  row: number;
  raw: Record<string, string>;
};

export type ParsedExercise = {
  /** Exactly as the file spelled it; the mapping ladder normalizes. */
  name: string;
  sets: ParsedSet[];
};

export type ParsedSession = {
  startedAt: Date;
  title: string;
  durationSeconds: number | null;
  notes: string | null;
  exercises: ParsedExercise[];
  /** Every record this session was assembled from, for the run's bookkeeping. */
  rowNumbers: number[];
};

export type ParsedWorkoutFile = {
  sessions: ParsedSession[];
  /** Data records seen, excluding the header. The identity's denominator. */
  rows: number;
  problems: ParseProblem[];
};

export type WorkoutImporter = {
  id: "strong";
  detect: (text: string) => boolean;
  parse: (text: string, options: WorkoutParseOptions) => ParsedWorkoutFile;
};

/** Sets across every session, which with `dataProblems` accounts for `rows`. */
export function countParsedSets(file: ParsedWorkoutFile): number {
  return file.sessions.reduce(
    (total, session) =>
      total +
      session.exercises.reduce((sets, exercise) => sets + exercise.sets.length, 0),
    0,
  );
}

/** Problems that belong to a data row, and so to a record. */
export function dataProblems(file: ParsedWorkoutFile): ParseProblem[] {
  return file.problems.filter((problem) => problem.row !== HEADER_ROW);
}

/** Problems that belong to the header, and so only to the run's report. */
export function headerProblems(file: ParsedWorkoutFile): ParseProblem[] {
  return file.problems.filter((problem) => problem.row === HEADER_ROW);
}
