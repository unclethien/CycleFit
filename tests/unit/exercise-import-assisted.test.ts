import { describe, expect, it } from "vitest";

import { deriveAssisted } from "@/server/imports/exercise-database/modality";

/**
 * Which workbook rows the importer flags as assisted: the band- and
 * machine-assisted moves, where a set records the help and not a load. The same
 * pattern backfilled the column in the migration that added it.
 */
describe("deriveAssisted", () => {
  it("flags the band-assisted catalog moves", () => {
    for (const name of [
      "Superband Assisted Bar Chin Up",
      "Superband Assisted Bar Commando Pull Up",
      "Superband Assisted Bar Muscle Up",
      "Superband Assisted Bar Pull Up",
      "Superband Assisted Dips",
      "Superband Assisted Nordic Hamstring Curl",
      "Superband Assisted Pistol Squat",
      "Superband Assisted Reverse Nordic",
    ]) {
      expect(deriveAssisted(name, "strength")).toBe(true);
    }
  });

  it("flags a machine- or band-assisted name in any case", () => {
    expect(deriveAssisted("Machine Assisted Pull Up", "strength")).toBe(true);
    expect(deriveAssisted("band assisted row", "bodyweight")).toBe(true);
  });

  it("leaves hand-, wall- and plate-assisted moves alone", () => {
    for (const name of [
      "Bodyweight Hand Assisted Pistol Squat",
      "Bodyweight Wall Assisted Hip Airplane",
      "Bodyweight Plate Assisted Hip Airplane",
      "Single Arm Dumbbell Suitcase Hand Assisted Ipsilateral Foot Elevated Single Leg Calf Raise",
    ]) {
      expect(deriveAssisted(name, "bodyweight")).toBe(false);
    }
  });

  it("needs the whole word, not a name that merely ends in band", () => {
    expect(deriveAssisted("Resistance Wristband Assisted Curl", "strength")).toBe(
      false,
    );
  });

  it("never flags a modality the body is not the load of", () => {
    for (const modality of ["timed", "distance", "cardio", "isometric"] as const) {
      expect(deriveAssisted("Superband Assisted Plank", modality)).toBe(false);
    }
  });
});
