import "server-only";

import { feelOfSet, FEEL_WORDS } from "@/lib/workouts/set-summary";
import { loadFromText } from "@/lib/workouts/load-units";
import { statusLabel } from "@/lib/workouts/session-display";
import { formatCsvRow, numberCell, textCell, type CsvCell } from "@/server/imports/csv";
import { findProfileSnapshotSettings } from "@/server/repositories/profile";
import {
  listExportedSets,
  type ExportedSet,
} from "@/server/repositories/session-history";
import { isUsableTimeZone, localDate, resolveTimeZone } from "@/server/time/zone";

/**
 * The workout history as one CSV file (docs/WORKOUT_EXPORT.md).
 *
 * One row per performed set of every finished or abandoned workout, built whole
 * in memory from one read and handed back as a string. Nothing is streamed: a
 * read that fails part way must fail the download, never end the file early in
 * a way that looks complete.
 *
 * Columns are named plainly and carry every measurement a set can record, so a
 * spreadsheet or another tracker loses nothing the app logged. Loads are
 * written in kilograms, the unit they are stored in, with the unit the set was
 * entered in and the load in that unit beside them. The names deliberately do
 * not match the Strong export the importer reads, so the file is not mistaken
 * for one if it is uploaded back.
 */

export const WORKOUT_EXPORT_COLUMNS = [
  "Date",
  "Start time",
  "Time zone",
  "Workout",
  "Status",
  "Exercise",
  "Set number",
  "Side",
  "Warm-up",
  "Load (kg)",
  "Entry unit",
  "Load (entry unit)",
  "Added load (kg)",
  "Assistance (kg)",
  "Bodyweight (kg)",
  "Reps",
  "Duration (seconds)",
  "Distance (m)",
  "Speed (km/h)",
  "Incline (%)",
  "Effort",
  "RIR",
  "RPE",
  "Exercise note",
  "Workout note",
] as const;

/** Windows line endings, as RFC 4180 writes them and every spreadsheet reads them. */
const RECORD_END = "\r\n";

/**
 * A byte-order mark, so Excel reads the file as UTF-8 rather than mangling every
 * accented exercise name; the app's own reader and other spreadsheets skip it.
 */
const BOM = "﻿";

/** What an ad-hoc workout is called on the history screens. */
const UNPLANNED_WORKOUT = "Unplanned workout";

const SIDE_LABELS: Record<ExportedSet["side"], string> = {
  both: "Both",
  left: "Left",
  right: "Right",
};

/**
 * The wall clock of an instant in a zone, as 24-hour `HH:MM`.
 *
 * `hourCycle: "h23"` rather than `hour12: false`, which renders midnight as
 * `24:00` under some ICU versions.
 */
function localClock(instant: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(instant);
}

/** A `numeric` column's text as a number, or null when unset. */
function numeric(text: string | null): number | null {
  return text === null ? null : Number(text);
}

type SessionStamp = { date: string; time: string; zone: string };

/**
 * The date, start time and zone of each workout, worked out once per workout
 * rather than once per set.
 *
 * The zone is the one the workout happened in. A workout from an early build
 * has none recorded, and one could hold text `Intl` refuses; both are read in
 * the account's own zone instead, and the Time zone column says which zone was
 * used, so the file never claims a zone it did not read the time in.
 */
function sessionStamps(
  rows: readonly ExportedSet[],
  fallbackZone: string,
): Map<string, SessionStamp> {
  const stamps = new Map<string, SessionStamp>();
  for (const row of rows) {
    if (stamps.has(row.sessionId)) continue;
    const zone =
      row.timezone !== null && isUsableTimeZone(row.timezone)
        ? row.timezone
        : fallbackZone;
    stamps.set(row.sessionId, {
      date: localDate(row.startedAt, zone),
      time: localClock(row.startedAt, zone),
      zone,
    });
  }
  return stamps;
}

function recordFor(row: ExportedSet, stamp: SessionStamp): CsvCell[] {
  const feel = feelOfSet(row);
  return [
    textCell(stamp.date),
    textCell(stamp.time),
    textCell(stamp.zone),
    textCell(row.dayName ?? UNPLANNED_WORKOUT),
    // Every exported row is a performed set, so its workout counts as trained
    // and an abandoned one reads "Abandoned" rather than "Discarded".
    textCell(statusLabel(row.sessionStatus, 1)),
    textCell(row.exerciseName),
    numberCell(row.setNumber),
    textCell(SIDE_LABELS[row.side]),
    textCell(row.isWarmup ? "Yes" : "No"),
    numberCell(numeric(row.loadKg)),
    textCell(row.entryUnit),
    // Blank when the set did not record which unit it was entered in: the
    // kilograms beside it are the whole truth, and a guessed unit is not.
    numberCell(row.entryUnit === null ? null : loadFromText(row.loadKg, row.entryUnit)),
    numberCell(numeric(row.addedLoadKg)),
    numberCell(numeric(row.assistedLoadKg)),
    numberCell(numeric(row.bodyweightKg)),
    numberCell(row.reps),
    numberCell(row.durationSeconds),
    numberCell(numeric(row.distanceM)),
    numberCell(numeric(row.speedKmh)),
    numberCell(numeric(row.inclinePct)),
    textCell(feel === null ? null : FEEL_WORDS[feel]),
    numberCell(row.rir),
    numberCell(numeric(row.rpe)),
    textCell(row.exerciseNotes),
    textCell(row.sessionNotes),
  ];
}

/**
 * The whole file: the header, then one record per set, in the order given.
 * Pure, so the formatting can be checked without a database.
 */
export function formatWorkoutCsv(
  rows: readonly ExportedSet[],
  fallbackZone: string,
): string {
  const stamps = sessionStamps(rows, fallbackZone);
  const header = formatCsvRow(WORKOUT_EXPORT_COLUMNS.map((name) => textCell(name)));
  const records = rows.map((row) => {
    const stamp = stamps.get(row.sessionId);
    if (stamp === undefined) throw new Error("A set's workout has no date.");
    return formatCsvRow(recordFor(row, stamp));
  });

  return BOM + [header, ...records].map((record) => record + RECORD_END).join("");
}

export type WorkoutExport = {
  /** `cyclefit-workouts-YYYY-MM-DD.csv`, dated in the account's own zone. */
  filename: string;
  csv: string;
};

/**
 * The signed-in user's history file. Throws when either read fails; the
 * caller answers that with an error, never with part of a file.
 */
export async function buildWorkoutExport(
  userId: string,
  now: Date = new Date(),
): Promise<WorkoutExport> {
  const settings = await findProfileSnapshotSettings(userId);
  const zone = resolveTimeZone(settings?.timezone);
  const rows = await listExportedSets(userId);

  return {
    filename: `cyclefit-workouts-${localDate(now, zone)}.csv`,
    csv: formatWorkoutCsv(rows, zone),
  };
}
