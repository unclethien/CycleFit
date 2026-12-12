/**
 * An RFC 4180 CSV reader and writer, hand-written.
 *
 * No dependency, for the reason `matchCandidate`'s Dice coefficient has none:
 * the whole grammar is quotes, doubled quotes, a delimiter and a record
 * separator, and a parser small enough to read in one sitting is easier to
 * trust with somebody's training history than a transitive tree is.
 *
 * The delimiter is SNIFFED rather than configured. Exports of the same app,
 * from the same phone, differ on it: a locale that writes decimals with a comma
 * separates columns with a semicolon instead. Asking the user which one their
 * file uses would be asking them to open it in a text editor first.
 *
 * The writer sits beside the reader so the reader can check its quoting: every
 * row the history export writes reads back through `parseCsv` to the values it
 * was given.
 *
 * Pure: no database, no environment, no `server-only`. Everything above it —
 * the importer registry, the services — is what knows about workouts.
 */

export type CsvDelimiter = "," | ";";

export type CsvTable = {
  /** Which separator the header line turned out to use. */
  delimiter: CsvDelimiter;
  /**
   * Records in file order, the header first. A record's index plus one is the
   * number a person counting lines would give it, which is what
   * `workout_import_records.row_number` stores — exact for a file with no
   * quoted newline in it, and the record's own position when there is one.
   */
  rows: string[][];
};

/** Byte-order mark: Excel writes one, and it would otherwise join column 1. */
const BOM = "﻿";

function withoutBom(text: string): string {
  return text.startsWith(BOM) ? text.slice(1) : text;
}

/**
 * Which separator the header line uses.
 *
 * Counted on the header only, and only outside quotes: a quoted workout note
 * three records down can contain any number of either, and a whole-file tally
 * would let the notes outvote the columns. A tie — a header with neither, so a
 * single column — reads as a comma, which is the shape every current export
 * has.
 */
export function sniffDelimiter(text: string): CsvDelimiter {
  const source = withoutBom(text);
  let quoted = false;
  let commas = 0;
  let semicolons = 0;

  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];

    if (char === '"') {
      quoted = !quoted;
      continue;
    }
    if (quoted) continue;
    if (char === "\n" || char === "\r") break;
    if (char === ",") commas += 1;
    else if (char === ";") semicolons += 1;
  }

  return semicolons > commas ? ";" : ",";
}

/**
 * The file as records of fields.
 *
 * Quoted fields may contain the delimiter, a newline, and a doubled quote
 * standing for one. A quote that appears after a field has already started is a
 * literal character rather than an error: `5"3` occurs in real notes, and
 * refusing the file over it would lose the whole history to punctuation.
 *
 * CRLF, LF and a lone CR all end a record. A blank record in the middle of the
 * file is KEPT — the caller reports it as a row that produced nothing, which is
 * what "no row is silently dropped" means — while a trailing newline ends the
 * last record rather than opening an empty one.
 */
export function parseCsv(
  text: string,
  delimiter: CsvDelimiter = sniffDelimiter(text),
): CsvTable {
  const source = withoutBom(text);
  const rows: string[][] = [];

  let row: string[] = [];
  let field = "";
  let quoted = false;
  let index = 0;

  const endField = (): void => {
    row.push(field);
    field = "";
  };

  const endRow = (): void => {
    endField();
    rows.push(row);
    row = [];
  };

  while (index < source.length) {
    const char = source[index];

    if (quoted) {
      if (char === '"') {
        if (source[index + 1] === '"') {
          field += '"';
          index += 2;
          continue;
        }
        quoted = false;
        index += 1;
        continue;
      }
      field += char;
      index += 1;
      continue;
    }

    if (char === '"' && field === "") {
      quoted = true;
      index += 1;
      continue;
    }

    if (char === delimiter) {
      endField();
      index += 1;
      continue;
    }

    if (char === "\r") {
      endRow();
      index += source[index + 1] === "\n" ? 2 : 1;
      continue;
    }

    if (char === "\n") {
      endRow();
      index += 1;
      continue;
    }

    field += char;
    index += 1;
  }

  // Anything still pending is the final record. After a trailing newline there
  // is nothing pending, so a file ending in one does not gain a blank record.
  // An unterminated quote closes here rather than throwing: the bytes before it
  // are still the user's workout.
  if (field !== "" || row.length > 0) endRow();

  return { delimiter, rows };
}

/**
 * One cell for `formatCsvRow`, carrying the kind of column it is in.
 *
 * The kind decides the formula guard, so it is stated by the caller rather than
 * guessed from the value. A number column takes a `number`: a numeric value
 * read back from Postgres arrives as text, and it has to be converted on
 * purpose before it can be written as a number, so a negative load can never be
 * mistaken for text and prefixed by accident.
 */
export type CsvCell =
  | { readonly kind: "text"; readonly value: string | null }
  | { readonly kind: "number"; readonly value: number | null };

/** A text cell. Null or undefined writes an empty cell. */
export function textCell(value: string | null | undefined): CsvCell {
  return { kind: "text", value: value ?? null };
}

/** A number cell. Null or undefined writes an empty cell. */
export function numberCell(value: number | null | undefined): CsvCell {
  return { kind: "number", value: value ?? null };
}

/**
 * The characters a spreadsheet reads as the start of a formula when they open
 * a cell: `=`, `+`, `-` and `@` begin one, and a leading tab or carriage return
 * is stripped by some importers, exposing whatever follows.
 */
const FORMULA_LEAD = /^[=+\-@\t\r]/;

/** What a text cell needs quoting for: the delimiters, a quote, a line break. */
const NEEDS_QUOTES = /[",;\r\n]/;

function textField(value: string): string {
  // Exercise names and notes come from people, imported files and analysed
  // clips, so any of them can start like a formula. The apostrophe is what a
  // spreadsheet itself uses to say "this is text"; it is shown, not evaluated.
  const guarded = FORMULA_LEAD.test(value) ? `'${value}` : value;
  return NEEDS_QUOTES.test(guarded) ? `"${guarded.replaceAll('"', '""')}"` : guarded;
}

function numberField(value: number): string {
  // A non-finite number would be written as a word ("NaN", "Infinity") in a
  // column that promises numbers. It cannot come from a numeric column, so it
  // is a caller's bug, and a whole export failing is better than one that
  // carries a wrong cell.
  if (!Number.isFinite(value)) {
    throw new RangeError(`A CSV number cell cannot hold ${String(value)}.`);
  }
  return String(value);
}

/**
 * One record, comma-separated, without its line ending.
 *
 * Text cells are quoted only when they need it, with a quote doubled inside,
 * and prefixed with an apostrophe when they start like a formula. Number cells
 * are written as numbers and never prefixed: a negative number is a number.
 */
export function formatCsvRow(cells: readonly CsvCell[]): string {
  return cells
    .map((cell) => {
      if (cell.value === null) return "";
      return cell.kind === "text" ? textField(cell.value) : numberField(cell.value);
    })
    .join(",");
}
