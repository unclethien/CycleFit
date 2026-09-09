/**
 * An RFC 4180 CSV reader, hand-written.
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
 * Pure: no database, no environment, no `server-only`. Everything above it —
 * the importer registry, the service — is what knows about workouts.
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
