import { describe, expect, it } from "vitest";

import {
  formatCsvRow,
  numberCell,
  parseCsv,
  sniffDelimiter,
  textCell,
} from "@/server/imports/csv";

/**
 * The CSV grammar, on its own.
 *
 * These are about the reader rather than about workouts: an export is somebody's
 * training history and the parser is the only thing between the bytes and the
 * database, so the cases that lose data silently — a quoted newline, a doubled
 * quote, a blank record in the middle of the file — are pinned here where a
 * failure names the grammar rule rather than a set count three layers up.
 */

describe("sniffDelimiter", () => {
  it("reads a comma header as comma-separated", () => {
    expect(sniffDelimiter("a,b,c\n1,2,3\n")).toBe(",");
  });

  it("reads a semicolon header as semicolon-separated", () => {
    expect(sniffDelimiter("a;b;c\n1;2;3\n")).toBe(";");
  });

  it("counts the header only, so a later note cannot outvote it", () => {
    // Three commas in one note against two semicolons in the header: a
    // whole-file tally would call this comma-separated and read every record as
    // a single field.
    const text = 'a;b;c\n1;2;"one, two, three, four"\n';

    expect(sniffDelimiter(text)).toBe(";");
  });

  it("ignores separators inside a quoted header cell", () => {
    expect(sniffDelimiter('a;"b;c;d";e\n')).toBe(";");
  });

  it("calls a single-column file comma-separated", () => {
    expect(sniffDelimiter("Notes\nsomething\n")).toBe(",");
  });

  it("looks past a byte-order mark", () => {
    expect(sniffDelimiter("﻿a;b\n1;2\n")).toBe(";");
  });
});

describe("parseCsv", () => {
  it("splits plain records into fields", () => {
    expect(parseCsv("a,b\n1,2\n").rows).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });

  it("strips the byte-order mark from the first field", () => {
    const { rows } = parseCsv("﻿Date,Reps\n2026-01-01,5\n");

    expect(rows[0]).toEqual(["Date", "Reps"]);
  });

  it("keeps the delimiter inside a quoted field", () => {
    expect(parseCsv('a,"one,two",c\n').rows).toEqual([["a", "one,two", "c"]]);
  });

  it("reads a doubled quote as one quote", () => {
    expect(parseCsv('a,"said ""no"" twice"\n').rows).toEqual([
      ["a", 'said "no" twice'],
    ]);
  });

  it("keeps a newline inside a quoted field in the same record", () => {
    const { rows } = parseCsv('a,"first\nsecond",c\n');

    expect(rows).toHaveLength(1);
    expect(rows[0]?.[1]).toBe("first\nsecond");
  });

  it("treats a quote after a field has started as a literal character", () => {
    // Real notes contain 5"3 and 45" bar. Refusing the file over punctuation
    // would lose a whole history to it.
    expect(parseCsv('a,5"3,c\n').rows).toEqual([["a", '5"3', "c"]]);
  });

  it("ends a record on CRLF, LF or a lone CR", () => {
    expect(parseCsv("a\r\nb\nc\rd").rows).toEqual([["a"], ["b"], ["c"], ["d"]]);
  });

  it("keeps a blank record in the middle of the file", () => {
    // A dropped blank line would renumber every record after it, which is what
    // `row_number` has to survive for a reported row to be findable.
    expect(parseCsv("a\n\nb\n").rows).toEqual([["a"], [""], ["b"]]);
  });

  it("does not turn a trailing newline into a blank record", () => {
    expect(parseCsv("a,b\n1,2\n").rows).toHaveLength(2);
    expect(parseCsv("a,b\r\n1,2\r\n").rows).toHaveLength(2);
  });

  it("keeps the last record when the file ends without a newline", () => {
    expect(parseCsv("a,b\n1,2").rows).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });

  it("keeps empty fields rather than collapsing them", () => {
    expect(parseCsv("a,,b\n").rows).toEqual([["a", "", "b"]]);
    expect(parseCsv(",\n").rows).toEqual([["", ""]]);
  });

  it("closes an unterminated quote at the end of the file", () => {
    // The bytes before the stray quote are still the user's workout.
    expect(parseCsv('a,"unfinished').rows).toEqual([["a", "unfinished"]]);
  });

  it("returns nothing for an empty file", () => {
    expect(parseCsv("").rows).toEqual([]);
  });

  it("honours an explicitly passed delimiter over the sniffed one", () => {
    expect(parseCsv("a;b\n", ",").rows).toEqual([["a;b"]]);
  });

  it("reports which delimiter it used", () => {
    expect(parseCsv("a;b\n").delimiter).toBe(";");
    expect(parseCsv("a,b\n").delimiter).toBe(",");
  });
});

describe("formatCsvRow", () => {
  /** One written row read back by the app's own reader, as the header would sniff it. */
  function roundTrip(row: string): string[] {
    const table = parseCsv(`a,b\r\n${row}\r\n`);
    return table.rows[1] ?? [];
  }

  it("writes plain cells separated by commas, with no terminator", () => {
    expect(formatCsvRow([textCell("Squat"), numberCell(5), numberCell(102.5)])).toBe(
      "Squat,5,102.5",
    );
  });

  it("survives a round trip through the reader with quotes, commas and newlines", () => {
    const awkward = [
      'Said "light", felt heavy',
      "line one\nline two",
      "carriage\r\nreturn",
      "semi;colon",
      "",
      "plain",
    ];

    const read = roundTrip(formatCsvRow(awkward.map((value) => textCell(value))));

    expect(read).toEqual(awkward);
  });

  it("writes an absent value as an empty cell, in either kind", () => {
    expect(formatCsvRow([textCell(null), numberCell(null), textCell("x")])).toBe(",,x");
    expect(formatCsvRow([textCell(undefined), numberCell(undefined)])).toBe(",");
  });

  it.each([
    ["an equals sign", "=SUM(A1:A9)"],
    ["a plus sign", "+1+1"],
    ["a minus sign", "-2+3"],
    ["an at sign", "@cmd"],
    ["a tab", "\t=1+1"],
    ["a carriage return", "\r=1+1"],
  ])(
    "prefixes a text cell that starts with %s so it is not run as a formula",
    (_label, value) => {
      const [cell] = roundTrip(formatCsvRow([textCell(value)]));

      expect(cell).toBe(`'${value}`);
    },
  );

  it("leaves a formula character alone when it is not the first", () => {
    expect(roundTrip(formatCsvRow([textCell("Row = 3 sets")]))).toEqual([
      "Row = 3 sets",
    ]);
  });

  it("writes a negative number as a number, never prefixed", () => {
    expect(formatCsvRow([numberCell(-2.5), numberCell(0)])).toBe("-2.5,0");
  });

  it("refuses a number that is not finite rather than writing a word into a number column", () => {
    expect(() => formatCsvRow([numberCell(Number.NaN)])).toThrow(RangeError);
    expect(() => formatCsvRow([numberCell(Number.POSITIVE_INFINITY)])).toThrow(
      RangeError,
    );
  });
});
