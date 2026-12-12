import { toKilograms } from "@/lib/workouts/load-units";

import { parseCsv } from "../csv";
import {
  HEADER_ROW,
  type ParsedExercise,
  type ParsedSession,
  type ParsedSet,
  type ParsedWorkoutFile,
  type ParseProblem,
  type WorkoutImporter,
  type WorkoutParseOptions,
} from "./contract";

/**
 * The Strong export (docs/WORKOUT_IMPORT.md).
 *
 * Two shapes, both real and both still in circulation: the current export
 * separates with commas and states no units, and an older one separates with
 * semicolons and carries `Weight Unit` and `Distance Unit` columns. A stated
 * unit always wins over the unit the uploader chose — the file knows what it
 * recorded, the uploader is remembering.
 *
 * Times are wall-clock with no offset. Read as UTC they would move a Chicago
 * evening workout onto the next day, which is the day the review, the heatmap
 * and the streak all count by, so they are resolved in the caller's zone.
 *
 * Nothing here throws on content. A row with an unreadable date, an unreadable
 * number, no exercise name, or a rest-timer marker where a set order belongs
 * becomes a problem carrying its own row number and its verbatim cells; the
 * service turns each into a record the person can read. The only refusal is
 * `detect` saying this is not a Strong file at all.
 */

const IMPORTER_ID = "strong" as const;

/** Column names this importer reads, normalized. */
const COLUMNS = {
  date: "date",
  workoutName: "workout name",
  duration: "duration",
  exerciseName: "exercise name",
  setOrder: "set order",
  weight: "weight",
  weightUnit: "weight unit",
  reps: "reps",
  distance: "distance",
  distanceUnit: "distance unit",
  seconds: "seconds",
  notes: "notes",
  workoutNotes: "workout notes",
  rpe: "rpe",
} as const;

/**
 * Without these four there is no workout: no instant, no session to hang it
 * on, no movement and no set. Everything else is optional, because the export
 * has gained and lost columns across versions.
 */
const REQUIRED_COLUMNS: readonly string[] = [
  COLUMNS.date,
  COLUMNS.workoutName,
  COLUMNS.exerciseName,
  COLUMNS.setOrder,
];

const KNOWN_COLUMNS: ReadonlySet<string> = new Set(Object.values(COLUMNS));

/** A set-order cell that is a marker rather than a number. */
const SET_ORDER_MARKERS = {
  warmup: "w",
  dropSet: "d",
  restTimer: "rest timer",
} as const;

/** `1h 5m 30s`, in any subset and any order the export has used. */
const DURATION_PATTERN = /(\d+(?:\.\d+)?)\s*([hms])/g;

/**
 * The whole cell, or nothing: `2026-08-03`, `2026-08-03 07:12` or
 * `2026-08-03 07:12:00`, with a `T` accepted for the space. Anchored at the end
 * so a zone or a meridiem the pattern does not understand is a report, not a
 * quietly wrong hour.
 */
const TIMESTAMP_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;

/** Header text as a comparison key: case, padding and punctuation collapsed. */
function normalizeHeader(cell: string): string {
  return cell
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

type ColumnIndex = Map<string, number>;

function indexColumns(header: readonly string[]): ColumnIndex {
  const index: ColumnIndex = new Map();

  for (const [position, cell] of header.entries()) {
    const name = normalizeHeader(cell);
    // First wins: a duplicated column name is one column with a stray copy,
    // and reading the later one would silently prefer the emptier of the two.
    if (name !== "" && !index.has(name)) index.set(name, position);
  }

  return index;
}

function detect(text: string): boolean {
  const { rows } = parseCsv(text);
  const header = rows[0];
  if (header === undefined) return false;

  const index = indexColumns(header);
  return REQUIRED_COLUMNS.every((column) => index.has(column));
}

/** A cell by column name; a column the file lacks reads as empty. */
function cell(row: readonly string[], index: ColumnIndex, column: string): string {
  const position = index.get(column);
  if (position === undefined) return "";
  return row[position]?.trim() ?? "";
}

/**
 * The row as the header names it, for `raw_data`.
 *
 * Keyed by the file's own header text rather than by this importer's
 * vocabulary, so a column it does not read is still stored — the row is kept
 * verbatim precisely so a later version can read more of it.
 */
function rawRow(
  row: readonly string[],
  header: readonly string[],
): Record<string, string> {
  const raw: Record<string, string> = {};

  for (const [position, value] of row.entries()) {
    const name = header[position]?.trim();
    raw[name === undefined || name === "" ? `column ${String(position + 1)}` : name] =
      value;
  }

  return raw;
}

/**
 * A wall-clock reading as the instant it names in a given zone.
 *
 * Two passes, because the offset depends on the instant it is being asked
 * about: the first pass guesses with the offset in force at the naive UTC
 * reading, the second corrects it with the offset in force at that guess. That
 * settles every case except the hour a spring-forward skips, where the reading
 * names no instant at all and the guess lands on the hour after it — which is
 * the same answer a phone would show.
 */
function instantInZone(
  parts: {
    year: number;
    month: number;
    day: number;
    hour: number;
    minute: number;
    second: number;
  },
  timeZone: string,
): Date | null {
  const naive = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );
  if (!Number.isFinite(naive)) return null;

  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    // An unusable zone is the caller's bug, not the file's; UTC keeps the
    // reading rather than losing the row.
    return new Date(naive);
  }

  const offsetAt = (instant: number): number => {
    const read: Record<string, number> = {};
    for (const part of formatter.formatToParts(new Date(instant))) {
      if (part.type !== "literal") read[part.type] = Number(part.value);
    }

    const asUtc = Date.UTC(
      read.year ?? parts.year,
      (read.month ?? parts.month) - 1,
      read.day ?? parts.day,
      read.hour ?? parts.hour,
      read.minute ?? parts.minute,
      read.second ?? parts.second,
    );

    return asUtc - instant;
  };

  const firstGuess = naive - offsetAt(naive);
  return new Date(naive - offsetAt(firstGuess));
}

function parseTimestamp(value: string, timeZone: string): Date | null {
  const match = TIMESTAMP_PATTERN.exec(value.trim());
  if (match === null) return null;

  const [, year, month, day, hour, minute, second] = match;

  const parts = {
    year: Number(year),
    month: Number(month),
    day: Number(day),
    hour: Number(hour ?? "0"),
    minute: Number(minute ?? "0"),
    second: Number(second ?? "0"),
  };

  // `Date.UTC` rolls an impossible reading over (February 31 becomes March 3,
  // hour 25 becomes the next day), so a reading is real only if it reads back
  // as the same six numbers.
  const roundTrip = new Date(
    Date.UTC(
      parts.year,
      parts.month - 1,
      parts.day,
      parts.hour,
      parts.minute,
      parts.second,
    ),
  );
  if (
    roundTrip.getUTCFullYear() !== parts.year ||
    roundTrip.getUTCMonth() + 1 !== parts.month ||
    roundTrip.getUTCDate() !== parts.day ||
    roundTrip.getUTCHours() !== parts.hour ||
    roundTrip.getUTCMinutes() !== parts.minute ||
    roundTrip.getUTCSeconds() !== parts.second
  ) {
    return null;
  }

  return instantInZone(parts, timeZone);
}

/** `1h 5m` as 3900. Null when the cell says nothing this understands. */
function parseDuration(value: string): number | null {
  const text = value.trim().toLowerCase();
  if (text === "") return null;

  let seconds = 0;
  let matched = false;

  for (const match of text.matchAll(DURATION_PATTERN)) {
    const amount = Number(match[1]);
    if (!Number.isFinite(amount)) continue;

    matched = true;
    seconds +=
      match[2] === "h" ? amount * 3600 : match[2] === "m" ? amount * 60 : amount;
  }

  // Not a problem row: the duration is a property of the workout, and a set is
  // still a set when the export wrote its length in a shape nobody has seen.
  return matched ? Math.round(seconds) : null;
}

type NumberCell = { ok: true; value: number | null } | { ok: false };

/**
 * A numeric cell, or a refusal.
 *
 * A decimal comma is accepted, because the export that separates columns with
 * semicolons comes from a locale that writes `62,5`. A blank cell is a stated
 * absence, not a failure — most rows leave distance and RPE empty.
 */
function parseNumber(value: string): NumberCell {
  const text = value.trim();
  if (text === "") return { ok: true, value: null };

  const normalized =
    text.includes(",") && !text.includes(".") ? text.replace(",", ".") : text;

  const parsed = Number(normalized);
  if (!Number.isFinite(parsed)) return { ok: false };

  return { ok: true, value: parsed };
}

function resolveWeightUnit(stated: string, fallback: "kg" | "lb"): "kg" | "lb" {
  const text = normalizeHeader(stated);
  if (text === "") return fallback;
  if (text.startsWith("kg") || text.startsWith("kilo")) return "kg";
  if (text.startsWith("lb") || text.startsWith("pound")) return "lb";
  return fallback;
}

/** Metres per unit of the stated distance; the export's own vocabulary. */
const METRES_PER: Record<string, number> = {
  m: 1,
  metres: 1,
  meters: 1,
  km: 1000,
  kilometres: 1000,
  kilometers: 1000,
  mi: 1609.344,
  miles: 1609.344,
  mile: 1609.344,
  ft: 0.3048,
  feet: 0.3048,
  yd: 0.9144,
  yards: 0.9144,
};

/**
 * Distance in metres.
 *
 * Without a `Distance Unit` column the file's unit follows the weight unit the
 * uploader chose, which is how the app that wrote it works: a metric profile
 * exports kilometres, an imperial one exports miles.
 */
function toMetres(value: number, stated: string, fallback: "kg" | "lb"): number {
  const text = normalizeHeader(stated);
  const factor = METRES_PER[text];
  if (factor !== undefined) return factor * value;

  return value * (fallback === "kg" ? 1000 : 1609.344);
}

function emptyRow(row: readonly string[]): boolean {
  return row.every((value) => value.trim() === "");
}

type SessionDraft = {
  startedAt: Date;
  title: string;
  durationSeconds: number | null;
  notes: string | null;
  rowNumbers: number[];
  exercises: Map<string, ParsedExercise>;
};

function parse(text: string, options: WorkoutParseOptions): ParsedWorkoutFile {
  const { rows } = parseCsv(text);
  const header = rows[0] ?? [];
  const index = indexColumns(header);
  const problems: ParseProblem[] = [];

  for (const name of header) {
    const normalized = normalizeHeader(name);
    if (normalized === "" || KNOWN_COLUMNS.has(normalized)) continue;

    // Reported against the header rather than against any row: it describes
    // the file, and it never becomes a record.
    problems.push({
      row: HEADER_ROW,
      reason: "unknown_column",
      raw: { column: name.trim() },
    });
  }

  const drafts = new Map<string, SessionDraft>();
  const order: string[] = [];

  const data = rows.slice(1);

  for (const [position, row] of data.entries()) {
    const rowNumber = position + 2;
    const raw = rawRow(row, header);

    if (emptyRow(row)) {
      problems.push({ row: rowNumber, reason: "missing_exercise", raw });
      continue;
    }

    const startedAt = parseTimestamp(cell(row, index, COLUMNS.date), options.timeZone);
    if (startedAt === null) {
      problems.push({ row: rowNumber, reason: "unparseable_date", raw });
      continue;
    }

    const exerciseName = cell(row, index, COLUMNS.exerciseName);
    if (exerciseName === "") {
      problems.push({ row: rowNumber, reason: "missing_exercise", raw });
      continue;
    }

    const setOrderRaw = cell(row, index, COLUMNS.setOrder);
    const marker = normalizeHeader(setOrderRaw);

    if (marker === SET_ORDER_MARKERS.restTimer) {
      problems.push({ row: rowNumber, reason: "rest_timer", raw });
      continue;
    }

    const isWarmup = marker === SET_ORDER_MARKERS.warmup;
    const isDropSet = marker === SET_ORDER_MARKERS.dropSet;

    if (!isWarmup && !isDropSet && !/^\d+$/.test(marker)) {
      problems.push({ row: rowNumber, reason: "bad_number", raw });
      continue;
    }

    const weight = parseNumber(cell(row, index, COLUMNS.weight));
    const reps = parseNumber(cell(row, index, COLUMNS.reps));
    const distance = parseNumber(cell(row, index, COLUMNS.distance));
    const seconds = parseNumber(cell(row, index, COLUMNS.seconds));
    const rpe = parseNumber(cell(row, index, COLUMNS.rpe));

    if (!weight.ok || !reps.ok || !distance.ok || !seconds.ok || !rpe.ok) {
      // The whole row, rather than the one cell: a set whose load could not be
      // read is not a set that was done with no load, and guessing would put a
      // wrong number in somebody's history where a report belongs.
      problems.push({ row: rowNumber, reason: "bad_number", raw });
      continue;
    }

    const weightUnit = resolveWeightUnit(
      cell(row, index, COLUMNS.weightUnit),
      options.unit,
    );

    const title = cell(row, index, COLUMNS.workoutName);
    const key = `${String(startedAt.getTime())} ${title}`;

    let draft = drafts.get(key);
    if (draft === undefined) {
      draft = {
        startedAt,
        title: title === "" ? "Imported workout" : title,
        durationSeconds: null,
        notes: null,
        rowNumbers: [],
        exercises: new Map(),
      };
      drafts.set(key, draft);
      order.push(key);
    }

    draft.rowNumbers.push(rowNumber);
    draft.durationSeconds ??= parseDuration(cell(row, index, COLUMNS.duration));

    const workoutNotes = cell(row, index, COLUMNS.workoutNotes);
    if (draft.notes === null && workoutNotes !== "") draft.notes = workoutNotes;

    let exercise = draft.exercises.get(exerciseName);
    if (exercise === undefined) {
      exercise = { name: exerciseName, sets: [] };
      draft.exercises.set(exerciseName, exercise);
    }

    const setNotes = cell(row, index, COLUMNS.notes);

    const set: ParsedSet = {
      order: exercise.sets.length + 1,
      // Zero is the export's placeholder for a set carrying no external load,
      // and a 0 kg barbell is a claim the history should not make.
      weightKg:
        weight.value === null || weight.value === 0
          ? null
          : toKilograms(weight.value, weightUnit),
      reps: reps.value === null ? null : Math.round(reps.value),
      distanceM:
        distance.value === null || distance.value === 0
          ? null
          : Math.round(
              toMetres(
                distance.value,
                cell(row, index, COLUMNS.distanceUnit),
                options.unit,
              ) * 100,
            ) / 100,
      seconds:
        seconds.value === null || seconds.value === 0
          ? null
          : Math.round(seconds.value),
      rpe: rpe.value,
      notes: setNotes === "" ? null : setNotes,
      unit: weightUnit,
      isWarmup,
      isDropSet,
      row: rowNumber,
      raw,
    };

    exercise.sets.push(set);
  }

  const sessions: ParsedSession[] = order.map((key) => {
    const draft = drafts.get(key) as SessionDraft;

    return {
      startedAt: draft.startedAt,
      title: draft.title,
      durationSeconds: draft.durationSeconds,
      notes: draft.notes,
      exercises: [...draft.exercises.values()],
      rowNumbers: draft.rowNumbers,
    };
  });

  return { sessions, rows: data.length, problems };
}

export const strongImporter: WorkoutImporter = { id: IMPORTER_ID, detect, parse };
