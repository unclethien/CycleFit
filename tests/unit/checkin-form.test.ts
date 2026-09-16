import { describe, expect, it } from "vitest";

import { nullableNumber } from "@/lib/forms/numbers";
import {
  BODYWEIGHT_RANGE,
  checkinFormSchema,
  isBodyweightInRange,
  isHumanBodyweight,
  toCheckinPayload,
} from "@/lib/workouts/checkin-form";
import { toKilograms } from "@/lib/workouts/load-units";
import { workoutOperationSchema } from "@/lib/workouts/operations";

/**
 * What the person typed becoming what the queue carries.
 *
 * The distinction the payload builder exists to keep is that a check-in
 * REPLACES the whole row rather than merging into it (OFFLINE_SYNC and the
 * applier both), so "not answered" and "answered zero" cannot be allowed to
 * arrive looking the same. Every test here is some version of that.
 */

const DATE = "2026-09-07";

const BLANK = checkinFormSchema.parse({});

describe("toCheckinPayload", () => {
  it("omits every question that was not answered", () => {
    const payload = toCheckinPayload(BLANK, DATE);

    // Not `energy: 0` — a zero would record "no energy at all" for someone who
    // simply skipped the question, and the applier writes the row wholesale.
    expect(payload).toEqual({ date: DATE });
  });

  it("carries the answers that were given", () => {
    const payload = toCheckinPayload(
      { ...BLANK, energy: 4, soreness: 2, sleepQuality: 5, notes: "Slept badly" },
      DATE,
    );

    expect(payload).toEqual({
      date: DATE,
      energy: 4,
      soreness: 2,
      sleepQuality: 5,
      notes: "Slept badly",
    });
  });

  it("omits an empty note rather than storing a blank string", () => {
    expect(toCheckinPayload({ ...BLANK, notes: "" }, DATE)).toEqual({ date: DATE });
  });

  it("converts pounds to kilograms", () => {
    const payload = toCheckinPayload(
      { ...BLANK, bodyweight: 185, bodyweightUnit: "lb" },
      DATE,
    );

    expect(payload.bodyweightKg).toBeCloseTo(83.91, 2);
  });

  it("passes kilograms through untouched", () => {
    const payload = toCheckinPayload(
      { ...BLANK, bodyweight: 82.55, bodyweightUnit: "kg" },
      DATE,
    );

    expect(payload.bodyweightKg).toBe(82.55);
  });

  it("omits bodyweight when it was not measured", () => {
    const payload = toCheckinPayload({ ...BLANK, bodyweight: null }, DATE);

    // Absent means "not measured", not "measured as nothing" — an omitted field
    // leaves the day's existing reading alone.
    expect("bodyweightKg" in payload).toBe(false);
  });

  it("produces a payload the wire contract accepts", () => {
    const operation = {
      operationId: "01936b3c-0000-7000-8000-000000000001",
      kind: "checkin" as const,
      entityId: "01936b3c-0000-7000-8000-000000000002",
      payload: toCheckinPayload(
        { ...BLANK, energy: 3, bodyweight: 185, bodyweightUnit: "lb" },
        DATE,
      ),
    };

    // The form schema and the wire schema are different objects; nothing but
    // this test stops the first producing something the second rejects.
    expect(workoutOperationSchema.safeParse(operation).success).toBe(true);
  });
});

describe("toKilograms", () => {
  it("rounds to the two decimals the column stores", () => {
    // Rounded here so the queue holds what the server will persist; otherwise
    // the value shown offline and the value read back afterwards differ in the
    // last digit for no reason the user could explain.
    expect(toKilograms(185, "lb")).toBe(83.91);
    expect(toKilograms(100.006, "kg")).toBe(100.01);
  });
});

describe("isBodyweightInRange", () => {
  it("accepts ordinary weights in either unit", () => {
    expect(isBodyweightInRange(82.5, "kg")).toBe(true);
    expect(isBodyweightInRange(185, "lb")).toBe(true);
  });

  it("rejects a weight numeric(5,2) could not hold", () => {
    // Without the bound Postgres raises a numeric overflow, which the drain
    // maps to a 5xx and retries forever on a value that will never be accepted.
    expect(isBodyweightInRange(1000, "kg")).toBe(false);
    expect(isBodyweightInRange(3000, "lb")).toBe(false);
  });

  it("rejects zero and negatives", () => {
    expect(isBodyweightInRange(0, "kg")).toBe(false);
    expect(isBodyweightInRange(-5, "kg")).toBe(false);
  });

  it("bounds pounds by what the column holds once converted, not by the raw number", () => {
    // 1500 lb is 680 kg, which the column takes; 2500 lb is 1134 kg, which it
    // does not. Bounding the typed number instead would refuse the first and
    // accept neither for the right reason.
    expect(isBodyweightInRange(1500, "lb")).toBe(true);
    expect(isBodyweightInRange(2500, "lb")).toBe(false);
  });
});

describe("isHumanBodyweight", () => {
  it("accepts weights people have", () => {
    expect(isHumanBodyweight(30, "kg")).toBe(true);
    expect(isHumanBodyweight(70, "kg")).toBe(true);
    expect(isHumanBodyweight(250, "kg")).toBe(true);
    expect(isHumanBodyweight(185, "lb")).toBe(true);
  });

  it("refuses what no person weighs", () => {
    expect(isHumanBodyweight(3, "kg")).toBe(false);
    expect(isHumanBodyweight(29, "kg")).toBe(false);
    expect(isHumanBodyweight(251, "kg")).toBe(false);
    expect(isHumanBodyweight(900, "kg")).toBe(false);
  });

  it("asks a different question from the column bound", () => {
    // The two exist side by side on purpose: this one is whether a person
    // weighs that, and `isBodyweightInRange` is whether numeric(5,2) holds it.
    // A form that reused the column bound would take 3 kg and 900 kg.
    expect(isBodyweightInRange(900, "kg")).toBe(true);
    expect(isHumanBodyweight(900, "kg")).toBe(false);
  });

  it("is the range the weigh-in sheet's slider runs over", () => {
    expect(BODYWEIGHT_RANGE.kg).toEqual({ min: 30, max: 250 });
    expect(BODYWEIGHT_RANGE.lb).toEqual({ min: 66, max: 550 });
  });
});

describe("nullableNumber", () => {
  it("reads an untouched or emptied input as absent", () => {
    // The three shapes react-hook-form actually hands a registered field.
    expect(nullableNumber("")).toBeNull();
    expect(nullableNumber(undefined)).toBeNull();
    expect(nullableNumber(null)).toBeNull();
  });

  it("does not turn a blank box into zero", () => {
    // `Number("")` is 0, which a positive-number schema reports as "too small"
    // — an error about a field the user deliberately left alone.
    expect(nullableNumber("")).not.toBe(0);
  });

  it("reads a typed number", () => {
    expect(nullableNumber("82.5")).toBe(82.5);
    expect(nullableNumber(0)).toBe(0);
  });

  it("reads unparseable text as absent rather than NaN", () => {
    expect(nullableNumber("abc")).toBeNull();
    expect(nullableNumber(Number.NaN)).toBeNull();
  });
});
