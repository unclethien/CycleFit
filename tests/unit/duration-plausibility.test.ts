import { describe, expect, it } from "vitest";

import {
  DURATION_JUMP_FACTOR,
  NO_TARGET_CEILING_SECONDS,
  durationToConfirm,
} from "@/domain/workouts/duration-plausibility";
import { setVariantFor } from "@/lib/workouts/modality";

/**
 * When a time is far enough past what the set asked for that it is more likely
 * a timer left running than a hold, so the logger asks before saving it.
 */

const hold = setVariantFor({ modality: "isometric" });
const timed = setVariantFor({ modality: "timed" });

describe("durationToConfirm", () => {
  it("asks past twice the target, and not at twice it", () => {
    expect(DURATION_JUMP_FACTOR).toBe(2);
    expect(
      durationToConfirm({ entry: { duration: 90 }, variant: hold, targetSeconds: 45 }),
    ).toBeNull();
    expect(
      durationToConfirm({ entry: { duration: 91 }, variant: hold, targetSeconds: 45 }),
    ).toEqual({ seconds: 91, comparison: { kind: "target", targetSeconds: 45 } });
  });

  it("asks past three minutes when the set has no target", () => {
    expect(NO_TARGET_CEILING_SECONDS).toBe(180);
    for (const targetSeconds of [null, 0]) {
      expect(
        durationToConfirm({ entry: { duration: 180 }, variant: hold, targetSeconds }),
      ).toBeNull();
      expect(
        durationToConfirm({ entry: { duration: 181 }, variant: hold, targetSeconds }),
      ).toEqual({ seconds: 181, comparison: { kind: "ceiling" } });
    }
  });

  it("asks about a timed exercise as well as a hold", () => {
    expect(
      durationToConfirm({
        entry: { duration: 720 },
        variant: timed,
        targetSeconds: 45,
      }),
    ).toEqual({ seconds: 720, comparison: { kind: "target", targetSeconds: 45 } });
  });

  it.each(["cardio", "distance"])(
    "checks a %s set with a duration cell",
    (modality) => {
      const variant = setVariantFor({ modality });
      expect(
        durationToConfirm({ entry: { duration: 181 }, variant, targetSeconds: null }),
      ).toMatchObject({ seconds: 181, comparison: { kind: "ceiling" } });
      expect(
        durationToConfirm({ entry: { duration: 1800 }, variant, targetSeconds: 1800 }),
      ).toBeNull();
    },
  );

  it("ignores values outside the exercise's fields", () => {
    for (const modality of ["strength", "bodyweight", "assisted"]) {
      expect(
        durationToConfirm({
          entry: { duration: 3600 },
          variant: setVariantFor({ modality }),
          targetSeconds: null,
        }),
      ).toBeNull();
    }
  });

  it("never asks about a blank or zero time", () => {
    for (const duration of [null, 0]) {
      expect(
        durationToConfirm({ entry: { duration }, variant: hold, targetSeconds: 45 }),
      ).toBeNull();
    }
  });

  it("does not ask again about a time already settled for the set", () => {
    expect(
      durationToConfirm({
        entry: { duration: 720 },
        variant: hold,
        targetSeconds: 45,
        settledSeconds: [null, 720],
      }),
    ).toBeNull();
    expect(
      durationToConfirm({
        entry: { duration: 725 },
        variant: hold,
        targetSeconds: 45,
        settledSeconds: [720],
      }),
    ).toEqual({ seconds: 725, comparison: { kind: "target", targetSeconds: 45 } });
  });
});
