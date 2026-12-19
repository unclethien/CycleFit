import { describe, expect, it } from "vitest";

import {
  EXERCISE_LATERALITIES,
  EXERCISE_MODALITIES,
} from "@/lib/exercises/list-params";
import {
  SET_FIELDS,
  setVariantFor,
  sidesFor,
  variantHasField,
  type SetField,
} from "@/lib/workouts/modality";

/**
 * Which controls a set row offers (PRODUCT_SPEC §9, §13).
 *
 * The interesting assertions here are the negative ones. A variant showing a
 * field it should not is how a treadmill interval acquires a LOAD box, and
 * nothing else in the stack would object: the wire format is wide-nullable by
 * design, so a nonsense measurement serialises and stores perfectly happily.
 */

describe("setVariantFor", () => {
  it("gives every modality in the enum a variant, so none falls through to strength by accident", () => {
    for (const modality of EXERCISE_MODALITIES) {
      expect(setVariantFor({ modality }).kind).toBe(modality);
    }
  });

  it("lays out each variant exactly as PRODUCT_SPEC §13 lists it", () => {
    const expected: Record<string, SetField[]> = {
      strength: ["load", "reps", "effort"],
      bodyweight: ["reps", "addedLoad", "effort"],
      timed: ["duration"],
      distance: ["distance", "duration"],
      cardio: ["duration", "distance", "speed", "incline"],
    };

    for (const [modality, fields] of Object.entries(expected)) {
      expect([...setVariantFor({ modality }).fields]).toEqual(fields);
    }
  });

  it("measures an isometric hold by duration first, with optional added weight and no load box", () => {
    const variant = setVariantFor({ modality: "isometric" });

    expect([...variant.fields]).toEqual(["duration", "addedLoad"]);
    expect(variantHasField(variant, "load")).toBe(false);
    expect(variantHasField(variant, "reps")).toBe(false);
    expect(variantHasField(variant, "effort")).toBe(false);
  });

  it("keeps a timed exercise to its duration alone", () => {
    const variant = setVariantFor({ modality: "timed" });

    expect([...variant.fields]).toEqual(["duration"]);
    expect(variantHasField(variant, "addedLoad")).toBe(false);
  });

  it("keeps a flagged isometric exercise isometric, with its added weight", () => {
    const variant = setVariantFor({ modality: "isometric", assisted: true });

    expect(variant.kind).toBe("isometric");
    expect([...variant.fields]).toEqual(["duration", "addedLoad"]);
  });

  it("never offers load, speed or incline to a modality that cannot express them", () => {
    for (const modality of ["timed", "distance", "cardio", "isometric"]) {
      expect(variantHasField(setVariantFor({ modality }), "load")).toBe(false);
    }

    for (const modality of [
      "strength",
      "bodyweight",
      "timed",
      "distance",
      "isometric",
    ]) {
      const variant = setVariantFor({ modality });
      expect(variantHasField(variant, "speed")).toBe(false);
      expect(variantHasField(variant, "incline")).toBe(false);
    }
  });

  /**
   * DATA_MODEL.md: assisted is not a modality. It is the exercise's own flag, or
   * a target on the PLANNING row, so a flagged chin-up always asks for the band's
   * help and an ordinary pull-up is assisted on a day the plan put a band on it
   * and bodyweight on a day it did not.
   */
  it("turns a rep-based exercise assisted when the exercise is flagged, with no plan target", () => {
    for (const modality of ["strength", "bodyweight"]) {
      const variant = setVariantFor({ modality, assisted: true });

      expect(variant.kind).toBe("assisted");
      expect([...variant.fields]).toEqual(["reps", "assistedLoad", "effort"]);
      expect(variantHasField(variant, "load")).toBe(false);
    }
  });

  it("is assisted when both the flag and a plan target say so", () => {
    expect(
      setVariantFor({
        modality: "strength",
        assisted: true,
        targetAssistedLoadKg: "18.00",
      }).kind,
    ).toBe("assisted");
  });

  it("reads an absent or false flag with no target as the plain modality", () => {
    for (const assisted of [undefined, null, false]) {
      expect(setVariantFor({ modality: "strength", assisted }).kind).toBe("strength");
      expect(setVariantFor({ modality: "bodyweight", assisted }).kind).toBe(
        "bodyweight",
      );
    }
  });

  it("ignores the flag on a modality the body is not the load of", () => {
    for (const modality of ["timed", "distance", "cardio", "isometric"]) {
      expect(setVariantFor({ modality, assisted: true }).kind).toBe(modality);
    }
  });

  it("turns a rep-based row assisted when the plan carries a target assisted load", () => {
    for (const modality of ["strength", "bodyweight"]) {
      const variant = setVariantFor({ modality, targetAssistedLoadKg: "18.00" });

      expect(variant.kind).toBe("assisted");
      expect([...variant.fields]).toEqual(["reps", "assistedLoad", "effort"]);
    }
  });

  it("leaves the variant alone when the plan names no assisted load", () => {
    for (const target of [null, undefined]) {
      expect(
        setVariantFor({ modality: "bodyweight", targetAssistedLoadKg: target }).kind,
      ).toBe("bodyweight");
    }
  });

  it("refuses to subtract assistance from a modality the body is not the load of", () => {
    for (const modality of ["timed", "distance", "cardio", "isometric"]) {
      expect(setVariantFor({ modality, targetAssistedLoadKg: "18.00" }).kind).toBe(
        modality,
      );
    }
  });

  /**
   * The modality enum is documented as extensible by additive migration, so a
   * client can outlive the deploy that served it — §11's reasoning about
   * unknown snapshot keys applies here too. Falling back beats throwing on the
   * one screen that has to work with no network.
   */
  it("falls back to strength for a modality this build has never heard of", () => {
    expect(setVariantFor({ modality: "hydrofoil" }).kind).toBe("strength");
  });

  it("declares no field outside the shared list", () => {
    for (const modality of EXERCISE_MODALITIES) {
      for (const field of setVariantFor({ modality }).fields) {
        expect(SET_FIELDS).toContain(field);
      }
    }
  });
});

describe("sidesFor", () => {
  /**
   * DATA_MODEL.md: unilateral logging is two rows sharing a set number, never
   * reps doubled into one. Two rows are what make "eight left, six right"
   * representable, and that asymmetry is the point of the exercise.
   */
  it("splits a unilateral set into a left and a right row", () => {
    expect([...sidesFor("unilateral")]).toEqual(["left", "right"]);
  });

  it("leaves every other laterality as one row", () => {
    for (const laterality of EXERCISE_LATERALITIES.filter((v) => v !== "unilateral")) {
      expect([...sidesFor(laterality)]).toEqual(["both"]);
    }
  });

  it("reads a missing laterality as bilateral rather than splitting it", () => {
    expect([...sidesFor(null)]).toEqual(["both"]);
    expect([...sidesFor(undefined)]).toEqual(["both"]);
  });
});
