import { describe, expect, it, vi } from "vitest";

import { parseCsv } from "@/server/imports/csv";
import { detectImporter } from "@/server/imports/workouts/registry";
import type { ExportedSet } from "@/server/repositories/session-history";

/**
 * The history file's shape, without a database.
 *
 * The route suite proves which rows are read and that only the caller's are;
 * this pins how a row is written: the columns, the time zone a workout is dated
 * in when it recorded none, and the measurements of sets that are not weight
 * times reps. Every file is read back with the app's own CSV reader.
 */

vi.mock("@/server/env", () => ({ env: { DEFAULT_TIMEZONE: "UTC" } }));
vi.mock("@/server/db/client", () => ({ db: {} }));

const { formatWorkoutCsv, WORKOUT_EXPORT_COLUMNS } =
  await import("@/server/services/workout-export");

function set(overrides: Partial<ExportedSet> = {}): ExportedSet {
  return {
    sessionId: "01936b3c-0000-7000-8000-000000000001",
    sessionStatus: "completed",
    startedAt: new Date("2026-11-03T23:30:00Z"),
    timezone: "America/Chicago",
    dayName: "Push A",
    sessionNotes: null,
    exerciseName: "Bench Press",
    exercisePosition: 1,
    exerciseNotes: null,
    setNumber: 1,
    side: "both",
    isWarmup: false,
    loadKg: "60.00",
    addedLoadKg: null,
    assistedLoadKg: null,
    bodyweightKg: null,
    entryUnit: "kg",
    reps: 5,
    durationSeconds: null,
    distanceM: null,
    speedKmh: null,
    inclinePct: null,
    rir: null,
    rpe: null,
    ...overrides,
  };
}

function records(csv: string): Record<string, string>[] {
  const [header, ...rows] = parseCsv(csv).rows;
  return rows.map((row) =>
    Object.fromEntries((header ?? []).map((name, index) => [name, row[index] ?? ""])),
  );
}

describe("formatWorkoutCsv", () => {
  it("opens with a byte-order mark and the header, and ends every record with CRLF", () => {
    const csv = formatWorkoutCsv([set()], "UTC");

    expect(csv.startsWith("﻿Date,Start time,")).toBe(true);
    expect(csv.endsWith("\r\n")).toBe(true);
    expect(csv.split("\r\n")).toHaveLength(3);
    expect(parseCsv(csv).rows[0]).toEqual([...WORKOUT_EXPORT_COLUMNS]);
  });

  it("writes only the header for an empty history", () => {
    expect(parseCsv(formatWorkoutCsv([], "UTC")).rows).toEqual([
      [...WORKOUT_EXPORT_COLUMNS],
    ]);
  });

  it("dates a workout with no usable zone in the account's zone, and says which", () => {
    const rows = records(
      formatWorkoutCsv(
        [
          set({ sessionId: "a", timezone: null }),
          set({ sessionId: "b", timezone: "Mars/Olympus_Mons" }),
          set({ sessionId: "c", timezone: "Europe/Berlin" }),
        ],
        "America/Chicago",
      ),
    );

    expect(rows.map((row) => [row.Date, row["Start time"], row["Time zone"]])).toEqual([
      ["2026-11-03", "17:30", "America/Chicago"],
      ["2026-11-03", "17:30", "America/Chicago"],
      ["2026-11-04", "00:30", "Europe/Berlin"],
    ]);
  });

  it("names an ad-hoc workout as the history screens do", () => {
    const [row] = records(formatWorkoutCsv([set({ dayName: null })], "UTC"));

    expect(row?.Workout).toBe("Unplanned workout");
  });

  it("leaves the entry-unit load blank when the set did not record a unit", () => {
    const [row] = records(formatWorkoutCsv([set({ entryUnit: null })], "UTC"));

    expect(row?.["Load (kg)"]).toBe("60");
    expect(row?.["Entry unit"]).toBe("");
    expect(row?.["Load (entry unit)"]).toBe("");
  });

  it("keeps the measurements of timed, cardio and bodyweight sets", () => {
    const rows = records(
      formatWorkoutCsv(
        [
          set({
            exerciseName: "Treadmill",
            loadKg: null,
            entryUnit: null,
            reps: null,
            durationSeconds: 600,
            distanceM: "1500.50",
            speedKmh: "9.00",
            inclinePct: "2.5",
          }),
          set({
            exerciseName: "Weighted Dip",
            loadKg: null,
            addedLoadKg: "10.00",
            bodyweightKg: "80.40",
            reps: 8,
            rpe: "8.5",
          }),
        ],
        "UTC",
      ),
    );

    expect(rows[0]).toMatchObject({
      "Duration (seconds)": "600",
      "Distance (m)": "1500.5",
      "Speed (km/h)": "9",
      "Incline (%)": "2.5",
      Reps: "",
      "Load (kg)": "",
    });
    expect(rows[1]).toMatchObject({
      "Added load (kg)": "10",
      "Bodyweight (kg)": "80.4",
      Reps: "8",
      RPE: "8.5",
      RIR: "",
      // RPE 8.5 is a rep and a half in reserve, inside the Hard tap's band.
      Effort: "Hard",
    });
  });

  it("writes the side of a unilateral set and marks a warm-up", () => {
    const rows = records(
      formatWorkoutCsv(
        [set({ side: "left", isWarmup: true }), set({ side: "right" })],
        "UTC",
      ),
    );

    expect(rows.map((row) => [row.Side, row["Warm-up"]])).toEqual([
      ["Left", "Yes"],
      ["Right", "No"],
    ]);
  });

  it("calls an abandoned workout with performed sets Abandoned", () => {
    const [row] = records(
      formatWorkoutCsv([set({ sessionStatus: "abandoned" })], "UTC"),
    );

    expect(row?.Status).toBe("Abandoned");
  });

  it("is not mistaken for a file the importer reads", () => {
    expect(detectImporter(formatWorkoutCsv([set()], "UTC"))).toBeNull();
  });
});
