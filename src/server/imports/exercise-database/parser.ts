import { readFileSync } from "node:fs";

import * as XLSX from "xlsx";

/**
 * Workbook parsing (docs/EXERCISE_IMPORT.md "Parsing config").
 *
 * Deliberately positional: the source sheet is externally authored, its header
 * row has inconsistent trailing whitespace, and two headers differ only by an
 * "Arms"/"Legs" suffix — so name-based lookup would silently mis-map columns.
 * Position is guarded by a header assertion that fails the whole run before any
 * row is read, which turns a future column reorder into a loud error instead of
 * a quietly corrupted import.
 *
 * No `server-only` import here: this module runs under plain `node` from
 * scripts/import-exercises.ts, where that guard throws (same reason
 * scripts/db-seed.ts builds its own pool instead of importing the app client).
 */

export const SHEET_NAME = "Exercises";

/** 1-based worksheet row holding the column headers. */
export const HEADER_ROW = 16;

/** First row of actual data. */
export const FIRST_DATA_ROW = 17;

/**
 * Column headers exactly as they appear in B16:AF16, trimmed.
 * Order is the contract — index 0 is column B.
 */
export const EXPECTED_HEADERS = [
  "Exercise",
  "Short YouTube Demonstration",
  "In-Depth YouTube Explanation",
  "Difficulty Level",
  "Target Muscle Group",
  "Prime Mover Muscle",
  "Secondary Muscle",
  "Tertiary Muscle",
  "Primary Equipment",
  "# Primary Items",
  "Secondary Equipment",
  "# Secondary Items",
  "Posture",
  "Single or Double Arm",
  "Continuous or Alternating Arms",
  "Grip",
  "Load Position (Ending)",
  "Continuous or Alternating Legs",
  "Foot Elevation",
  "Combination Exercises",
  "Movement Pattern #1",
  "Movement Pattern #2",
  "Movement Pattern #3",
  "Plane Of Motion #1",
  "Plane Of Motion #2",
  "Plane Of Motion #3",
  "Body Region",
  "Force Type",
  "Mechanics",
  "Laterality",
  "Primary Exercise Classification",
] as const;

/**
 * Field keys in column order (B..AF), parallel to EXPECTED_HEADERS.
 * Six of these are unmapped in DATA_MODEL and survive only in `raw_data` —
 * see docs/EXERCISE_IMPORT.md "Unmapped columns".
 */
export const FIELD_KEYS = [
  "name",
  "shortDemo",
  "inDepthExplanation",
  "difficulty",
  "targetMuscleGroup",
  "primeMoverMuscle",
  "secondaryMuscle",
  "tertiaryMuscle",
  "primaryEquipment",
  "primaryItems",
  "secondaryEquipment",
  "secondaryItems",
  "posture",
  "singleOrDoubleArm",
  "continuousOrAlternatingArms",
  "grip",
  "loadPositionEnding",
  "continuousOrAlternatingLegs",
  "footElevation",
  "combinationExercises",
  "movementPattern1",
  "movementPattern2",
  "movementPattern3",
  "planeOfMotion1",
  "planeOfMotion2",
  "planeOfMotion3",
  "bodyRegion",
  "forceType",
  "mechanics",
  "laterality",
  "primaryClassification",
] as const;

export type FieldKey = (typeof FIELD_KEYS)[number];

/** Zero-based worksheet column of the first data column (B). */
const FIRST_COLUMN_INDEX = 1;

export type ParsedRow = {
  /** 1-based worksheet row, so a report line points at the real spreadsheet. */
  sourceRowNumber: number;
  /** Trimmed cell text per field; empty/whitespace-only becomes null. */
  values: Record<FieldKey, string | null>;
  /** Hyperlink targets, which live in the relationship, not the cell text. */
  shortDemoUrl: string | null;
  inDepthExplanationUrl: string | null;
  /** Verbatim row keyed by the header text, stored as `raw_data`. */
  raw: Record<string, string | null>;
};

export type HeaderDiffEntry = {
  column: string;
  expected: string | null;
  actual: string | null;
};

/**
 * A header mismatch aborts the run before the transaction opens. Carries the
 * diff so the caller can persist it in `import_runs.report`.
 */
export class HeaderMismatchError extends Error {
  readonly diff: HeaderDiffEntry[];

  constructor(diff: HeaderDiffEntry[]) {
    const lines = diff.map(
      (entry) =>
        `  ${entry.column}: expected ${JSON.stringify(entry.expected)}, found ${JSON.stringify(entry.actual)}`,
    );

    super(
      [
        `Workbook header row ${String(HEADER_ROW)} does not match the expected ${String(EXPECTED_HEADERS.length)} columns.`,
        ...lines,
        "",
        "The sheet layout changed. Re-inspect it and update docs/EXERCISE_IMPORT.md",
        "before importing — positional mapping is only safe while this holds.",
      ].join("\n"),
    );

    this.name = "HeaderMismatchError";
    this.diff = diff;
  }
}

export class SheetMissingError extends Error {
  constructor(available: string[]) {
    super(
      `Workbook has no sheet named ${JSON.stringify(SHEET_NAME)}. Found: ${available.join(", ")}`,
    );
    this.name = "SheetMissingError";
  }
}

function cellAt(
  sheet: XLSX.WorkSheet,
  row: number,
  columnOffset: number,
): XLSX.CellObject | undefined {
  const address = XLSX.utils.encode_cell({
    r: row - 1,
    c: FIRST_COLUMN_INDEX + columnOffset,
  });

  return sheet[address] as XLSX.CellObject | undefined;
}

/** Trimmed cell text, or null for blank/whitespace-only cells. */
function cellText(cell: XLSX.CellObject | undefined): string | null {
  if (!cell || cell.v === undefined || cell.v === null) return null;

  const text = String(cell.v).trim();
  return text === "" ? null : text;
}

/**
 * Hyperlink target. Cell text is a static label ("Video Demonstration"), so the
 * URL only exists on the relationship — absent on rows with no video, which is
 * normal rather than an error.
 */
function cellHyperlink(cell: XLSX.CellObject | undefined): string | null {
  const target = cell?.l?.Target;
  if (typeof target !== "string") return null;

  const trimmed = target.trim();
  return trimmed === "" ? null : trimmed;
}

/** Column letter for a field offset, for human-readable diffs. */
export function columnLetter(offset: number): string {
  return XLSX.utils.encode_col(FIRST_COLUMN_INDEX + offset);
}

/**
 * Compares row 16 against EXPECTED_HEADERS and returns the mismatches.
 * Empty array means the layout is the one this importer was written against.
 */
export function diffHeaders(sheet: XLSX.WorkSheet): HeaderDiffEntry[] {
  const diff: HeaderDiffEntry[] = [];
  const usedRange = XLSX.utils.decode_range(sheet["!ref"] ?? "A1:A1");
  const expectedLastColumn = FIRST_COLUMN_INDEX + EXPECTED_HEADERS.length - 1;

  if (usedRange.s.c !== FIRST_COLUMN_INDEX) {
    diff.push({
      column: "used range start",
      expected: XLSX.utils.encode_col(FIRST_COLUMN_INDEX),
      actual: XLSX.utils.encode_col(usedRange.s.c),
    });
  }

  if (usedRange.e.c !== expectedLastColumn) {
    diff.push({
      column: "used range end",
      expected: XLSX.utils.encode_col(expectedLastColumn),
      actual: XLSX.utils.encode_col(usedRange.e.c),
    });
  }

  for (let offset = 0; offset < EXPECTED_HEADERS.length; offset += 1) {
    const actual = cellText(cellAt(sheet, HEADER_ROW, offset));
    const expected = EXPECTED_HEADERS[offset] ?? null;

    if (actual !== expected) {
      diff.push({ column: columnLetter(offset), expected, actual });
    }
  }

  return diff;
}

export type ParseResult = {
  rows: ParsedRow[];
  /** Highest worksheet row inspected, for the report's row accounting. */
  lastRowScanned: number;
};

/**
 * Reads the `Exercises` sheet into rows.
 *
 * Throws HeaderMismatchError before touching any data row, so a layout change
 * can never produce a partially-mapped import.
 */
export function parseWorkbook(filePath: string): ParseResult {
  // SheetJS's ESM build has no filesystem binding unless `set_fs` is called
  // globally; handing it a buffer keeps that wiring out of the module.
  return parseWorkbookBuffer(readFileSync(filePath));
}

/** Buffer entry point — what the tests and the path-based reader both use. */
export function parseWorkbookBuffer(contents: Buffer): ParseResult {
  const workbook = XLSX.read(contents, { type: "buffer" });
  const sheet = workbook.Sheets[SHEET_NAME];

  if (!sheet) throw new SheetMissingError(workbook.SheetNames);

  const diff = diffHeaders(sheet);
  if (diff.length > 0) throw new HeaderMismatchError(diff);

  return parseRows(sheet);
}

/** Row scan, split out so header-failure paths never reach it. */
export function parseRows(sheet: XLSX.WorkSheet): ParseResult {
  const range = XLSX.utils.decode_range(sheet["!ref"] ?? "A1:A1");
  const lastRow = range.e.r + 1;
  const rows: ParsedRow[] = [];

  let rowNumber = FIRST_DATA_ROW;

  for (; rowNumber <= lastRow; rowNumber += 1) {
    const values = {} as Record<FieldKey, string | null>;
    const raw: Record<string, string | null> = {};

    for (let offset = 0; offset < FIELD_KEYS.length; offset += 1) {
      const key = FIELD_KEYS[offset];
      const header = EXPECTED_HEADERS[offset];
      if (!key || !header) continue;

      const text = cellText(cellAt(sheet, rowNumber, offset));
      values[key] = text;
      raw[header] = text;
    }

    // Terminator per docs/EXERCISE_IMPORT.md: name AND primary equipment both
    // empty. Either one alone is a data problem to report, not end-of-data.
    if (values.name === null && values.primaryEquipment === null) break;

    const shortDemoUrl = cellHyperlink(cellAt(sheet, rowNumber, 1));
    const inDepthExplanationUrl = cellHyperlink(cellAt(sheet, rowNumber, 2));

    // Kept in raw_data because the URL is the only meaningful content of these
    // two cells — the visible text is a label shared by every row.
    raw["Short YouTube Demonstration URL"] = shortDemoUrl;
    raw["In-Depth YouTube Explanation URL"] = inDepthExplanationUrl;

    rows.push({
      sourceRowNumber: rowNumber,
      values,
      shortDemoUrl,
      inDepthExplanationUrl,
      raw,
    });
  }

  return { rows, lastRowScanned: rowNumber };
}
