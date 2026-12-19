import { describe, expect, it } from "vitest";

import {
  importedSetMeasurements,
  MAX_HOLD_SECONDS,
} from "@/server/imports/workouts/imported-set-measurements";

/**
 * How an imported set's single weight column is read for the exercise it
 * resolved to. The database round trip is covered in
 * tests/integration/workout-import-holds.test.ts.
 */

const strongRow = {
  loadKg: "10",
  addedLoadKg: null,
  reps: 1,
  durationSeconds: 45,
};

describe("an imported set on a hold", () => {
  it("stores the file's weight as added weight and drops reps", () => {
    expect(importedSetMeasurements("isometric", strongRow)).toEqual({
      loadKg: null,
      addedLoadKg: "10",
      reps: null,
      durationSeconds: 45,
    });
  });

  it("leaves a zero, negative or missing weight out", () => {
    for (const loadKg of ["0", "-5", null]) {
      expect(
        importedSetMeasurements("isometric", { ...strongRow, loadKg }).addedLoadKg,
        String(loadKg),
      ).toBeNull();
    }
  });

  it("caps the seconds at the logger's limit", () => {
    expect(MAX_HOLD_SECONDS).toBe(86_400);
    expect(
      importedSetMeasurements("isometric", { ...strongRow, durationSeconds: 200_000 })
        .durationSeconds,
    ).toBe(86_400);
    expect(
      importedSetMeasurements("isometric", { ...strongRow, durationSeconds: null })
        .durationSeconds,
    ).toBeNull();
  });
});

describe("an imported set on any other type", () => {
  it("is returned exactly as given", () => {
    for (const modality of ["strength", "bodyweight", "timed", "distance", "cardio"]) {
      const huge = { ...strongRow, durationSeconds: 200_000 };
      expect(importedSetMeasurements(modality, huge), modality).toBe(huge);
    }
  });
});
