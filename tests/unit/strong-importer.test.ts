import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  countParsedSets,
  dataProblems,
  headerProblems,
  type ParsedWorkoutFile,
} from "@/server/imports/workouts/contract";
import { detectImporter, WORKOUT_IMPORTERS } from "@/server/imports/workouts/registry";
import { strongImporter } from "@/server/imports/workouts/strong";

/**
 * Reading a Strong export.
 *
 * Both shapes are fixtures rather than inline strings because both are real
 * files: the current export separates with commas and states no unit, the older
 * one separates with semicolons, carries `Weight Unit` and writes decimals with
 * a comma. They hold the same three workouts, so every assertion below can be
 * made against either and disagreement between them is the bug.
 *
 * The identity the whole feature is judged on is asserted here at its source:
 * the sets the parser produced plus the rows it reported equals the number of
 * data rows in the file. A row that vanished silently fails this test before it
 * can reach the database.
 */

const COMMA = readFileSync("tests/fixtures/strong-comma.csv", "utf8");
const SEMICOLON = readFileSync("tests/fixtures/strong-semicolon.csv", "utf8");

const CHICAGO = "America/Chicago";

function parseComma(unit: "kg" | "lb" = "lb", timeZone = CHICAGO): ParsedWorkoutFile {
  return strongImporter.parse(COMMA, { unit, timeZone });
}

function parseSemicolon(
  unit: "kg" | "lb" = "lb",
  timeZone = CHICAGO,
): ParsedWorkoutFile {
  return strongImporter.parse(SEMICOLON, { unit, timeZone });
}

describe("detect", () => {
  it("recognises both export shapes", () => {
    expect(strongImporter.detect(COMMA)).toBe(true);
    expect(strongImporter.detect(SEMICOLON)).toBe(true);
  });

  it("does not recognise a file without the four columns it needs", () => {
    expect(strongImporter.detect("Date,Workout Name,Duration\n2026-01-01,A,1h\n")).toBe(
      false,
    );
  });

  it("does not recognise an empty file", () => {
    expect(strongImporter.detect("")).toBe(false);
  });

  it("ignores header case and punctuation", () => {
    const header = "DATE,Workout_Name,Exercise Name,set-order\n";

    expect(strongImporter.detect(header)).toBe(true);
  });

  it("is what the registry answers with", () => {
    expect(WORKOUT_IMPORTERS).toContain(strongImporter);
    expect(detectImporter(COMMA)?.id).toBe("strong");
    expect(detectImporter(SEMICOLON)?.id).toBe("strong");
    expect(detectImporter("name,slug\nBench,bench\n")).toBeNull();
  });
});

describe("the counts identity", () => {
  it("accounts for every data row of the comma file", () => {
    const file = parseComma();

    expect(file.rows).toBe(13);
    expect(countParsedSets(file) + dataProblems(file).length).toBe(file.rows);
  });

  it("accounts for every data row of the semicolon file", () => {
    const file = parseSemicolon();

    expect(file.rows).toBe(13);
    expect(countParsedSets(file) + dataProblems(file).length).toBe(file.rows);
  });

  it("produces ten sets and three reported rows from either file", () => {
    for (const file of [parseComma(), parseSemicolon()]) {
      expect(countParsedSets(file)).toBe(10);
      expect(dataProblems(file)).toHaveLength(3);
    }
  });
});

describe("sessions", () => {
  it("groups the rows into three workouts in file order", () => {
    for (const file of [parseComma(), parseSemicolon()]) {
      expect(file.sessions.map((session) => session.title)).toEqual([
        "Push Day",
        "Leg Day",
        "Conditioning",
      ]);
    }
  });

  it("resolves the wall-clock reading in the caller's zone", () => {
    const [push, legs, conditioning] = parseComma().sessions;

    // 07:12 in Chicago in August is 12:12 UTC. Read as UTC instead, the last
    // workout would land on a different local day, which is the day the review
    // window, the heatmap and the streak all count by.
    expect(push?.startedAt.toISOString()).toBe("2026-08-03T12:12:00.000Z");
    expect(legs?.startedAt.toISOString()).toBe("2026-08-05T23:03:00.000Z");
    expect(conditioning?.startedAt.toISOString()).toBe("2026-08-07T11:30:00.000Z");
  });

  it("reads the same file differently in a different zone", () => {
    const [push] = parseComma("lb", "UTC").sessions;

    expect(push?.startedAt.toISOString()).toBe("2026-08-03T07:12:00.000Z");
  });

  it("reads the duration as seconds", () => {
    for (const file of [parseComma(), parseSemicolon()]) {
      expect(file.sessions.map((session) => session.durationSeconds)).toEqual([
        3900, 2880, 1320,
      ]);
    }
  });

  it("keeps the workout note", () => {
    for (const file of [parseComma(), parseSemicolon()]) {
      expect(file.sessions.map((session) => session.notes)).toEqual([
        "Chest and triceps",
        "Legs only",
        "Short session",
      ]);
    }
  });

  it("records the row numbers each workout was built from", () => {
    const [push, legs, conditioning] = parseComma().sessions;

    // The reported rows are not here: row 5 is a rest timer and row 11 an
    // unreadable weight, and neither became part of a workout.
    expect(push?.rowNumbers).toEqual([2, 3, 4, 6, 7]);
    expect(legs?.rowNumbers).toEqual([8, 9, 10]);
    expect(conditioning?.rowNumbers).toEqual([12, 13]);
  });

  it("groups exercises within a workout by their name in the file", () => {
    const [push, legs, conditioning] = parseComma().sessions;

    expect(push?.exercises.map((exercise) => exercise.name)).toEqual([
      "Bench Variation 00",
      "Cable Woodchopper Pro",
    ]);
    expect(legs?.exercises.map((exercise) => exercise.name)).toEqual([
      "Air Squat Variation 18",
    ]);
    expect(conditioning?.exercises.map((exercise) => exercise.name)).toEqual([
      "Bench Variation 00",
      "Air Squat Variation 18",
    ]);
  });

  it("numbers the sets within each exercise from one", () => {
    const [push] = parseComma().sessions;

    expect(push?.exercises[0]?.sets.map((set) => set.order)).toEqual([1, 2, 3]);
    expect(push?.exercises[1]?.sets.map((set) => set.order)).toEqual([1, 2]);
  });
});

describe("sets", () => {
  it("converts the uploader's pounds to kilograms", () => {
    const [push] = parseComma("lb").sessions;
    const bench = push?.exercises[0]?.sets ?? [];

    expect(bench.map((set) => set.weightKg)).toEqual([20.41, 61.23, 61.23]);
  });

  it("takes the pounds as kilograms when that is what the uploader said", () => {
    const [push] = parseComma("kg").sessions;

    expect(push?.exercises[0]?.sets.map((set) => set.weightKg)).toEqual([45, 135, 135]);
  });

  it("lets a stated unit override the uploader", () => {
    // The uploader said pounds; every row of this file says kg. The file knows
    // what it recorded, the uploader is remembering.
    const [push] = parseSemicolon("lb").sessions;

    expect(push?.exercises[0]?.sets.map((set) => set.weightKg)).toEqual([
      20, 62.5, 62.5,
    ]);
  });

  it("carries the unit each row was read in, stated or chosen", () => {
    // Stated kilograms beat an upload in pounds; with no unit column the
    // upload's own choice is the row's unit.
    const stated = parseSemicolon("lb").sessions[0]?.exercises[0]?.sets ?? [];
    const chosen = parseComma("lb").sessions[0]?.exercises[0]?.sets ?? [];

    expect(stated.map((set) => set.unit)).toEqual(["kg", "kg", "kg"]);
    expect(chosen.map((set) => set.unit)).toEqual(["lb", "lb", "lb"]);
  });

  it("reads a decimal comma", () => {
    const [push] = parseSemicolon().sessions;

    expect(push?.exercises[0]?.sets[1]?.weightKg).toBe(62.5);
    expect(push?.exercises[0]?.sets[1]?.rpe).toBe(7.5);
    expect(push?.exercises[1]?.sets[0]?.weightKg).toBe(11.25);
  });

  it("reads a weight of zero as no external load", () => {
    // A 0 kg barbell is a claim the history should not make; a bodyweight set
    // carries reps and nothing else.
    for (const file of [parseComma(), parseSemicolon()]) {
      const squats = file.sessions[1]?.exercises[0]?.sets ?? [];

      expect(squats.map((set) => set.weightKg)).toEqual([null, null, null]);
      expect(squats.map((set) => set.reps)).toEqual([20, 18, 12]);
    }
  });

  it("flags a warm-up set and still counts it", () => {
    for (const file of [parseComma(), parseSemicolon()]) {
      const bench = file.sessions[0]?.exercises[0]?.sets ?? [];

      expect(bench.map((set) => set.isWarmup)).toEqual([true, false, false]);
      expect(bench).toHaveLength(3);
    }
  });

  it("flags a drop set and still counts it", () => {
    for (const file of [parseComma(), parseSemicolon()]) {
      const squats = file.sessions[1]?.exercises[0]?.sets ?? [];

      expect(squats.map((set) => set.isDropSet)).toEqual([false, false, true]);
    }
  });

  it("keeps the RPE the export wrote", () => {
    const [push, , conditioning] = parseComma().sessions;

    expect(push?.exercises[0]?.sets.map((set) => set.rpe)).toEqual([null, 7.5, 8]);
    expect(conditioning?.exercises[0]?.sets[0]?.rpe).toBe(9);
  });

  it("keeps a note containing a quote and a newline", () => {
    for (const file of [parseComma(), parseSemicolon()]) {
      const note = file.sessions[2]?.exercises[0]?.sets[0]?.notes;

      expect(note).toBe('Grip felt "narrow" today.\nElbows tucked.');
    }
  });

  it("keeps a row that records only a duration", () => {
    const held = parseComma().sessions[2]?.exercises[1]?.sets[0];

    expect(held?.seconds).toBe(60);
    expect(held?.reps).toBeNull();
    expect(held?.weightKg).toBeNull();
    expect(held?.notes).toBe("Held the bottom");
  });

  it("converts a stated distance to metres", () => {
    const held = parseSemicolon().sessions[2]?.exercises[1]?.sets[0];

    expect(held?.distanceM).toBe(1500);
    expect(held?.seconds).toBe(60);
  });

  it("carries the row number and the verbatim cells on every set", () => {
    const bench = parseComma().sessions[0]?.exercises[0]?.sets[1];

    expect(bench?.row).toBe(3);
    expect(bench?.raw["Weight"]).toBe("135");
    expect(bench?.raw["Workout Name"]).toBe("Push Day");
  });
});

describe("reported rows", () => {
  it("reports a rest timer, an unreadable number and an unreadable date", () => {
    for (const file of [parseComma(), parseSemicolon()]) {
      expect(
        dataProblems(file).map((problem) => [problem.row, problem.reason]),
      ).toEqual([
        [5, "rest_timer"],
        [11, "bad_number"],
        [14, "unparseable_date"],
      ]);
    }
  });

  it("keeps the whole row with the report", () => {
    const [, badNumber] = dataProblems(parseComma());

    expect(badNumber?.raw["Weight"]).toBe("heavy");
    expect(badNumber?.raw["Exercise Name"]).toBe("Air Squat Variation 18");
  });

  it("reports a row with no exercise name", () => {
    const file = strongImporter.parse(
      "Date,Workout Name,Exercise Name,Set Order\n2026-08-03 07:12:00,Push Day,,1\n",
      { unit: "kg", timeZone: CHICAGO },
    );

    expect(dataProblems(file).map((problem) => problem.reason)).toEqual([
      "missing_exercise",
    ]);
    expect(file.sessions).toEqual([]);
  });

  it("reports a blank row rather than dropping it", () => {
    // A dropped blank row would renumber every row after it, so a person told
    // "row 9 could not be read" would be looking at row 8.
    const file = strongImporter.parse(
      "Date,Workout Name,Exercise Name,Set Order\n\n2026-08-03 07:12:00,Push Day,Bench,1\n",
      { unit: "kg", timeZone: CHICAGO },
    );

    expect(file.rows).toBe(2);
    expect(dataProblems(file).map((problem) => problem.row)).toEqual([2]);
    expect(countParsedSets(file) + dataProblems(file).length).toBe(file.rows);
  });

  it("reports an unknown column against the header and not against a row", () => {
    const file = strongImporter.parse(
      "Date,Workout Name,Exercise Name,Set Order,Mood\n2026-08-03 07:12:00,Push Day,Bench,1,good\n",
      { unit: "kg", timeZone: CHICAGO },
    );

    expect(headerProblems(file).map((problem) => problem.raw["column"])).toEqual([
      "Mood",
    ]);
    // The row itself is a set: a column this importer does not read is a fact
    // about the file, not a reason to refuse somebody's workout.
    expect(dataProblems(file)).toEqual([]);
    expect(countParsedSets(file)).toBe(1);
  });

  it("keeps an unread column in the stored cells", () => {
    const file = strongImporter.parse(
      "Date,Workout Name,Exercise Name,Set Order,Mood\n2026-08-03 07:12:00,Push Day,Bench,1,good\n",
      { unit: "kg", timeZone: CHICAGO },
    );

    expect(file.sessions[0]?.exercises[0]?.sets[0]?.raw["Mood"]).toBe("good");
  });

  it("parses a file with only a header into nothing at all", () => {
    const file = strongImporter.parse("Date,Workout Name,Exercise Name,Set Order\n", {
      unit: "kg",
      timeZone: CHICAGO,
    });

    expect(file.rows).toBe(0);
    expect(file.sessions).toEqual([]);
    expect(dataProblems(file)).toEqual([]);
  });
});

describe("timestamps", () => {
  /** One set on the given Date cell, read in UTC so the instant is the cell. */
  function parseDate(cellText: string): ParsedWorkoutFile {
    return strongImporter.parse(
      `Date,Workout Name,Exercise Name,Set Order\n"${cellText}",Push Day,Bench,1\n`,
      { unit: "kg", timeZone: "UTC" },
    );
  }

  it.each([
    ["a leap day", "2024-02-29 10:00:00", "2024-02-29T10:00:00.000Z"],
    ["the last minute of a day", "2026-08-03 23:59", "2026-08-03T23:59:00.000Z"],
    ["the last second of a day", "2026-08-03 23:59:59", "2026-08-03T23:59:59.000Z"],
    ["midnight", "2026-08-03 00:00:00", "2026-08-03T00:00:00.000Z"],
    ["a one-digit hour", "2026-08-03 7:05:09", "2026-08-03T07:05:09.000Z"],
    ["a T separator", "2026-08-03T07:12:00", "2026-08-03T07:12:00.000Z"],
    ["a date alone", "2026-08-03", "2026-08-03T00:00:00.000Z"],
    ["the last day of a month", "2026-04-30 12:00:00", "2026-04-30T12:00:00.000Z"],
    ["padding around the cell", "  2026-08-03 07:12:00  ", "2026-08-03T07:12:00.000Z"],
  ])("reads %s", (_label, cellText, iso) => {
    const file = parseDate(cellText);

    expect(dataProblems(file)).toEqual([]);
    expect(file.sessions[0]?.startedAt.toISOString()).toBe(iso);
  });

  it.each([
    ["February 31", "2026-02-31 10:00:00"],
    ["a leap day in a common year", "2026-02-29 10:00:00"],
    ["a leap day in a century that is not one", "1900-02-29 10:00:00"],
    ["April 31", "2026-04-31 10:00:00"],
    ["month 13", "2026-13-01 10:00:00"],
    ["month 0", "2026-00-10 10:00:00"],
    ["day 0", "2026-08-00 10:00:00"],
    ["hour 24", "2026-08-03 24:00:00"],
    ["hour 25", "2026-08-03 25:00:00"],
    ["minute 60", "2026-08-03 10:60:00"],
    ["second 60", "2026-08-03 10:00:60"],
    ["a trailing meridiem", "2026-08-03 07:12:00 PM"],
    ["a trailing zone", "2026-08-03T07:12:00Z"],
    ["a trailing fraction", "2026-08-03 07:12:00.500"],
    ["trailing text", "2026-08-03 07:12:00 and then some"],
    ["a date followed by text", "2026-08-03 sometime"],
    ["a clock with no date", "07:12:00"],
  ])("reports %s instead of normalizing it", (_label, cellText) => {
    const file = parseDate(cellText);

    expect(dataProblems(file).map((problem) => problem.reason)).toEqual([
      "unparseable_date",
    ]);
    expect(file.sessions).toEqual([]);
  });
});
