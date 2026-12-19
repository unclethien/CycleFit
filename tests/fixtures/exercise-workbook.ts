import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as XLSX from "xlsx";

import {
  EXPECTED_HEADERS,
  HEADER_ROW,
  SHEET_NAME,
} from "@/server/imports/exercise-database/parser";

/**
 * Fixture workbooks, built in code rather than committed as binaries.
 *
 * `.xlsx` is gitignored repo-wide (docs/DATA_SOURCES.md — the real workbook is a
 * licensed provenance artifact that must never be committed), so a checked-in
 * fixture file is not available to us. Generating it here is the better trade
 * anyway: the fixture is diffable, and the exact quirk each row exercises is
 * visible next to the assertions that depend on it.
 *
 * Every quirk in the real v2.9 sheet that the importer has to survive is
 * represented: the near-duplicate Arms/Legs headers, `Unsorted*` sentinels, a
 * `None` secondary equipment, present and absent hyperlinks, a Mechanics value
 * outside the enum, and both flavours of duplicate name.
 */

type CellValue = string | number | null;

/** Column offsets within the B..AF block, for readability at the call sites. */
const COLUMN = {
  name: 0,
  shortDemo: 1,
  inDepth: 2,
  difficulty: 3,
  targetMuscleGroup: 4,
  primeMover: 5,
  secondaryMuscle: 6,
  tertiaryMuscle: 7,
  primaryEquipment: 8,
  primaryItems: 9,
  secondaryEquipment: 10,
  secondaryItems: 11,
  posture: 12,
  singleOrDoubleArm: 13,
  continuousArms: 14,
  grip: 15,
  loadPosition: 16,
  continuousLegs: 17,
  footElevation: 18,
  combination: 19,
  movementPattern1: 20,
  movementPattern2: 21,
  movementPattern3: 22,
  plane1: 23,
  plane2: 24,
  plane3: 25,
  bodyRegion: 26,
  forceType: 27,
  mechanics: 28,
  laterality: 29,
  classification: 30,
} as const;

export type FixtureRow = {
  cells: Partial<Record<keyof typeof COLUMN, CellValue>>;
  /** Hyperlink targets, which live on the relationship rather than cell text. */
  shortDemoUrl?: string;
  inDepthUrl?: string;
};

/** The label every hyperlinked cell shows; the URL is what actually matters. */
export const DEMO_CELL_TEXT = "Video Demonstration";
export const EXPLANATION_CELL_TEXT = "In-Depth Explanation";

/** A complete, well-formed row: a barbell bench press unless overridden. */
export function baseRow(
  name: string,
  overrides: Partial<Record<keyof typeof COLUMN, CellValue>> = {},
): Partial<Record<keyof typeof COLUMN, CellValue>> {
  return {
    name,
    difficulty: "Intermediate",
    targetMuscleGroup: "Chest",
    primeMover: "Pectoralis Major",
    secondaryMuscle: "Triceps Brachii",
    tertiaryMuscle: null,
    primaryEquipment: "Barbell",
    primaryItems: 1,
    secondaryEquipment: "None",
    secondaryItems: null,
    posture: "Supine",
    singleOrDoubleArm: "Double Arm",
    continuousArms: "Continuous",
    grip: "Pronated",
    loadPosition: "Front Rack",
    continuousLegs: "No Legs",
    footElevation: "No Elevation",
    combination: "Single Exercise",
    movementPattern1: "Horizontal Push",
    movementPattern2: null,
    movementPattern3: null,
    plane1: "Sagittal Plane",
    plane2: null,
    plane3: null,
    bodyRegion: "Upper Body",
    forceType: "Push",
    mechanics: "Compound",
    laterality: "Bilateral",
    classification: "Bodybuilding",
    ...overrides,
  };
}

/** Slugs the fixture rows produce, so tests never re-derive them by hand. */
export const FIXTURE_SLUGS = {
  benchPress: "fixture-bench-press",
  bodyweightPlank: "fixture-bodyweight-plank",
  sentinelRow: "fixture-sentinel-row",
  badMechanics: "fixture-bad-mechanics",
  isometricHold: "fixture-isometric-hold",
} as const;

/** Row after the terminator; proves the scan stops instead of reading on. */
export const AFTER_TERMINATOR_NAME = "Fixture Should Never Be Imported";

/**
 * A muscle the fixture deliberately files under two different groups, to pin
 * down which occurrence wins. `MINORITY_GROUP` appears first but only once.
 */
export const SHARED_MUSCLE = "Fixture Shared Muscle";
export const MINORITY_GROUP = "Abdominals";
export const MAJORITY_GROUP = "Chest";

export const FIXTURE_ROWS: FixtureRow[] = [
  // Both hyperlinks present.
  {
    cells: baseRow("Fixture Bench Press", {
      shortDemo: DEMO_CELL_TEXT,
      inDepth: EXPLANATION_CELL_TEXT,
    }),
    shortDemoUrl: "https://youtu.be/fixture-bench-short",
    inDepthUrl: "https://youtu.be/fixture-bench-deep",
  },
  // Bodyweight + "None" secondary equipment → bodyweight modality. No links.
  {
    cells: baseRow("Fixture Bodyweight Plank", {
      primaryEquipment: "Bodyweight",
      secondaryEquipment: "None",
      movementPattern1: "Anti-Extension",
      difficulty: "Novice",
    }),
  },
  // `Unsorted*` sentinels in two mapped columns, plus a real secondary
  // equipment so the "None" handling is not the only path covered.
  {
    cells: baseRow("Fixture Sentinel Row", {
      forceType: "Unsorted*",
      classification: "Unsorted*",
      secondaryEquipment: "Bench (Flat)",
      secondaryItems: 2,
      difficulty: "Grand Master",
      laterality: "Contralateral",
      shortDemo: DEMO_CELL_TEXT,
    }),
    shortDemoUrl: "https://youtu.be/fixture-sentinel",
  },
  // Mechanics outside the enum — the observed v2.9 defect.
  {
    cells: baseRow("Fixture Bad Mechanics", { mechanics: "Pull" }),
  },
  // Isometric Hold in the second pattern slot → isometric modality.
  {
    cells: baseRow("Fixture Isometric Hold", {
      movementPattern1: "Horizontal Push",
      movementPattern2: "Isometric Hold",
      plane2: "Frontal Plane",
    }),
  },
  // Byte-identical repeat of the first row.
  {
    cells: baseRow("Fixture Bench Press", {
      shortDemo: DEMO_CELL_TEXT,
      inDepth: EXPLANATION_CELL_TEXT,
    }),
    shortDemoUrl: "https://youtu.be/fixture-bench-short",
    inDepthUrl: "https://youtu.be/fixture-bench-deep",
  },
  // Same name as the sentinel row, different classification — ambiguous.
  {
    cells: baseRow("Fixture Sentinel Row", {
      forceType: "Unsorted*",
      classification: "Calisthenics",
      secondaryEquipment: "Bench (Flat)",
      secondaryItems: 2,
      difficulty: "Grand Master",
      laterality: "Contralateral",
      shortDemo: DEMO_CELL_TEXT,
    }),
    shortDemoUrl: "https://youtu.be/fixture-sentinel",
  },
  // Blank name but populated primary equipment: NOT the terminator (that needs
  // both empty), so this reaches normalization and must fail as a row rather
  // than ending the scan or aborting the import.
  {
    cells: baseRow("", { name: null }),
  },
  // Same name as the first row apart from casing. `slugify` lowercases, so
  // this must collapse onto the existing exercise instead of creating a second.
  {
    cells: baseRow("FIXTURE BENCH PRESS"),
  },
  // The next three rows disagree about which group SHARED_MUSCLE belongs to,
  // and the disagreement is arranged so first-occurrence and majority give
  // different answers: the minority group is named first. Two later rows
  // outvote it, so a majority rule parents the muscle to MAJORITY_GROUP while a
  // first-occurrence rule would pick MINORITY_GROUP.
  {
    cells: baseRow("Fixture Minority Group", {
      targetMuscleGroup: MINORITY_GROUP,
      primeMover: SHARED_MUSCLE,
      secondaryMuscle: null,
    }),
  },
  {
    cells: baseRow("Fixture Majority One", {
      targetMuscleGroup: MAJORITY_GROUP,
      primeMover: SHARED_MUSCLE,
      secondaryMuscle: null,
    }),
  },
  {
    cells: baseRow("Fixture Majority Two", {
      targetMuscleGroup: MAJORITY_GROUP,
      primeMover: SHARED_MUSCLE,
      secondaryMuscle: null,
    }),
  },
];

/** Data rows the scan should see (everything before the terminator). */
export const FIXTURE_DATA_ROW_COUNT = FIXTURE_ROWS.length;

/**
 * What a clean import of the fixture produces. Kept here so a new fixture row
 * and the counts it changes cannot drift apart.
 */
export const FIXTURE_EXPECTED = {
  created: 8,
  updated: 0,
  /** Two same-name repeats plus the casing-only variant. */
  skippedDuplicate: 3,
  /** The blank-name row. */
  failed: 1,
} as const;

/** 1-based worksheet rows of the specially-shaped fixture rows. */
export const FIXTURE_ROW_NUMBERS = {
  benchPress: HEADER_ROW + 1,
  sentinelRow: HEADER_ROW + 3,
  identicalDuplicate: HEADER_ROW + 6,
  divergentDuplicate: HEADER_ROW + 7,
  blankName: HEADER_ROW + 8,
  casingDuplicate: HEADER_ROW + 9,
} as const;

function toAoa(rows: FixtureRow[]): CellValue[][] {
  const aoa: CellValue[][] = [];

  // Rows 1-15: preamble. Marketing copy and tutorial links in the real sheet;
  // the importer must skip these unconditionally, never scan them for data.
  for (let row = 1; row < HEADER_ROW; row += 1) {
    aoa.push([null, `Preamble line ${String(row)} — not data`]);
  }

  aoa.push([null, ...EXPECTED_HEADERS]);

  for (const row of rows) {
    const cells: CellValue[] = [null];

    for (const key of Object.keys(COLUMN) as (keyof typeof COLUMN)[]) {
      cells[COLUMN[key] + 1] = row.cells[key] ?? null;
    }

    aoa.push(cells);
  }

  // Terminator: name and primary equipment both empty. Other columns are
  // populated so the test proves the terminator rule, not "row is blank".
  const terminator: CellValue[] = [null];
  terminator[COLUMN.posture + 1] = "Trailing junk";
  aoa.push(terminator);

  const afterTerminator: CellValue[] = [null];
  afterTerminator[COLUMN.name + 1] = AFTER_TERMINATOR_NAME;
  afterTerminator[COLUMN.primaryEquipment + 1] = "Barbell";
  aoa.push(afterTerminator);

  return aoa;
}

/** A workbook of the given rows, laid out like the source file. */
export function buildWorkbook(
  rows: FixtureRow[],
  mutateHeader?: (headers: string[]) => void,
): Buffer {
  const aoa = toAoa(rows);

  if (mutateHeader) {
    const headerRow = aoa[HEADER_ROW - 1];
    if (!headerRow) throw new Error("fixture is missing its header row");

    const headers = headerRow.slice(1).map((value) => String(value ?? ""));
    mutateHeader(headers);
    aoa[HEADER_ROW - 1] = [null, ...headers];
  }

  const sheet = XLSX.utils.aoa_to_sheet(aoa);

  // The real workbook's used range begins at B. `aoa_to_sheet` includes the
  // leading null placeholder as column A in `!ref`, even though it writes no A
  // cell, so normalize the fixture to the source workbook's actual extent.
  const usedRange = XLSX.utils.decode_range(sheet["!ref"] ?? "B1:AF1");
  usedRange.s.c = XLSX.utils.decode_col("B");
  sheet["!ref"] = XLSX.utils.encode_range(usedRange);

  // Hyperlinks are attached after the fact: aoa_to_sheet only carries values,
  // and the URL lives on the cell's relationship, not its text.
  rows.forEach((row, index) => {
    const worksheetRow = HEADER_ROW + index + 1;

    const attach = (columnOffset: number, target: string | undefined) => {
      if (!target) return;

      const address = XLSX.utils.encode_cell({
        r: worksheetRow - 1,
        c: columnOffset + 1,
      });

      const cell = sheet[address] as XLSX.CellObject | undefined;
      if (cell) cell.l = { Target: target };
    };

    attach(COLUMN.shortDemo, row.shortDemoUrl);
    attach(COLUMN.inDepth, row.inDepthUrl);
  });

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, SHEET_NAME);

  // A second sheet, like the real workbook, to prove only `Exercises` is read.
  XLSX.utils.book_append_sheet(
    workbook,
    XLSX.utils.aoa_to_sheet([["Contact Information"], ["Not exercise data"]]),
    "Contact Information",
  );

  return XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }) as Buffer;
}

/** The well-formed fixture. */
export function buildFixtureWorkbook(): Buffer {
  return buildWorkbook(FIXTURE_ROWS);
}

/** Same rows, one header cell altered — must hard-fail before any write. */
export function buildBrokenHeaderWorkbook(): Buffer {
  return buildWorkbook(FIXTURE_ROWS, (headers) => {
    headers[COLUMN.grip] = "Grip Style";
  });
}

/** A workbook whose declared used range stops before the required AF column. */
export function buildShortExtentWorkbook(): Buffer {
  const workbook = XLSX.read(buildFixtureWorkbook(), { type: "buffer" });
  const sheet = workbook.Sheets[SHEET_NAME];
  if (!sheet) throw new Error("fixture is missing its exercise sheet");

  delete sheet[`AF${String(HEADER_ROW)}`];
  const range = XLSX.utils.decode_range(sheet["!ref"] ?? "B1:AF1");
  range.e.c = XLSX.utils.decode_col("AE");
  sheet["!ref"] = XLSX.utils.encode_range(range);

  return XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }) as Buffer;
}

/**
 * A valid B:AF workbook carrying one used cell outside the supported extent.
 * `AH` deliberately leaves `AG` blank so a one-cell lookahead cannot miss it.
 */
export function buildOutOfRangeExtentWorkbook(column: "AG" | "AH"): Buffer {
  const workbook = XLSX.read(buildFixtureWorkbook(), { type: "buffer" });
  const sheet = workbook.Sheets[SHEET_NAME];
  if (!sheet) throw new Error("fixture is missing its exercise sheet");

  const address = `${column}${String(HEADER_ROW + 1)}`;
  sheet[address] = { t: "s", v: "Unsupported trailing data" };

  const range = XLSX.utils.decode_range(sheet["!ref"] ?? "B1:AF1");
  range.e.c = XLSX.utils.decode_col(column);
  sheet["!ref"] = XLSX.utils.encode_range(range);

  return XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }) as Buffer;
}

/** A valid B:AF workbook carrying one unexpected used cell in column A. */
export function buildLeadingOutOfRangeExtentWorkbook(): Buffer {
  const workbook = XLSX.read(buildFixtureWorkbook(), { type: "buffer" });
  const sheet = workbook.Sheets[SHEET_NAME];
  if (!sheet) throw new Error("fixture is missing its exercise sheet");

  sheet[`A${String(HEADER_ROW + 1)}`] = {
    t: "s",
    v: "Unsupported leading data",
  };

  const range = XLSX.utils.decode_range(sheet["!ref"] ?? "B1:AF1");
  range.s.c = XLSX.utils.decode_col("A");
  sheet["!ref"] = XLSX.utils.encode_range(range);

  return XLSX.write(workbook, { type: "buffer", bookType: "xlsx" }) as Buffer;
}

/** What the revised workbook changes the first row's join data to. */
export const REVISED_BENCH_PRESS = {
  primeMover: "Pectoralis Minor",
  primaryEquipment: "Dumbbell",
  movementPattern: "Vertical Push",
  plane: "frontal",
  shortDemoUrl: "https://youtu.be/fixture-bench-short-v2",
} as const;

/**
 * A fixture whose content differs, to exercise the update path.
 *
 * Deliberately changes join-table data (muscle, equipment, movement pattern,
 * plane, media URL) as well as two scalar columns: with scalars alone, dropping
 * the join-row deletion would be invisible, because re-inserting an identical
 * tuple no-ops against the row already there — and media, which has no
 * uniqueness constraint, would silently double instead.
 */
export function buildRevisedFixtureWorkbook(): Buffer {
  const revised = FIXTURE_ROWS.map((row, index) =>
    index === 0
      ? {
          ...row,
          cells: {
            ...row.cells,
            difficulty: "Advanced",
            posture: "Prone",
            primeMover: REVISED_BENCH_PRESS.primeMover,
            primaryEquipment: REVISED_BENCH_PRESS.primaryEquipment,
            movementPattern1: REVISED_BENCH_PRESS.movementPattern,
            plane1: "Frontal Plane",
          },
          shortDemoUrl: REVISED_BENCH_PRESS.shortDemoUrl,
        }
      : row,
  );

  return buildWorkbook(revised);
}

/** Writes a workbook buffer somewhere runImport can read it. */
export function writeWorkbookFile(contents: Buffer, name = "fixture.xlsx"): string {
  const directory = mkdtempSync(join(tmpdir(), "cyclefit-fixture-"));
  const path = join(directory, name);

  writeFileSync(path, contents);
  return path;
}
