import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { resetUi } from "@/features/ui/sheet-store";
import { Sheets } from "@/features/ui/sheets";
import {
  hasExerciseDetails,
  openExerciseDetails,
} from "@/features/workouts/exercise-card-sheets";

/**
 * The exercise's saved details, as the sheet shows them. The catalogue can
 * hold empty text and empty lists, and the sheet must never draw an empty
 * paragraph or an empty list for them, nor be offered when nothing is left.
 */

const NOTHING = {
  description: null,
  primaryMuscles: [],
  secondaryMuscles: [],
  equipment: [],
};

afterEach(() => {
  cleanup();
  resetUi();
});

describe("whether an exercise has details worth a sheet", () => {
  it("does not count a description that is empty or only spaces", () => {
    expect(hasExerciseDetails({ ...NOTHING, description: "" })).toBe(false);
    expect(hasExerciseDetails({ ...NOTHING, description: "   " })).toBe(false);
  });

  it("does not count lists that hold only blank entries", () => {
    expect(hasExerciseDetails({ ...NOTHING, equipment: [" "] })).toBe(false);
  });

  it("counts a real description or one real fact", () => {
    expect(hasExerciseDetails({ ...NOTHING, description: "Keep torso upright." })).toBe(
      true,
    );
    expect(hasExerciseDetails({ ...NOTHING, primaryMuscles: ["Quadriceps"] })).toBe(
      true,
    );
  });

  it("is not offered for a copy saved before details existed", () => {
    expect(hasExerciseDetails(undefined)).toBe(false);
  });
});

describe("the details sheet", () => {
  it("shows a description alone without an empty list under it", () => {
    render(<Sheets />);
    act(() =>
      openExerciseDetails({
        name: "Back Squat",
        details: { ...NOTHING, description: "Keep torso upright." },
      }),
    );

    const sheet = screen.getByTestId("exercise-details-sheet");
    expect(sheet.textContent).toContain("Keep torso upright.");
    expect(sheet.querySelector("dl")).toBeNull();
  });

  it("shows the facts without an empty paragraph when the description is blank", () => {
    render(<Sheets />);
    act(() =>
      openExerciseDetails({
        name: "Back Squat",
        details: { ...NOTHING, description: "  ", equipment: ["Barbell", " "] },
      }),
    );

    const sheet = screen.getByTestId("exercise-details-sheet");
    expect(sheet.querySelector("p")).toBeNull();
    expect(sheet.querySelectorAll("dt")).toHaveLength(1);
    expect(sheet.querySelector("dd")?.textContent).toBe("Barbell");
  });
});
