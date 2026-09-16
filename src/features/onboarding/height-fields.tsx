"use client";

import { useState } from "react";

import { NumberField } from "@/components/controls";
import {
  INCHES_PER_FOOT,
  fromCentimetres,
  toCentimetres,
} from "@/lib/workouts/height-units";
import type { UnitSystem } from "@/lib/workouts/load-units";

/**
 * Height, entered in the unit system the screen is currently showing.
 *
 * Shared by onboarding and Settings, the way the equipment picker and the
 * schedule fields already are: one pair of imperial boxes, one composition rule
 * and one carry, so the two screens cannot accept different heights.
 *
 * Imperial is two whole-number fields composed into the one stored value, and
 * the pair is this component's own state: the display number is what someone is
 * working with, and deriving it back from the centimetres on every keystroke is
 * the convert-and-convert-back chain `load-units.ts` warns about.
 *
 * A blank field yields `undefined`. What that means is the caller's to decide —
 * Settings reads it as "leave the stored height alone", onboarding's schema
 * reads it as the answer that is still missing.
 */

export function HeightFields({
  unitSystem,
  heightCm,
  invalid,
  onChange,
  testIdPrefix,
}: {
  unitSystem: UnitSystem;
  heightCm: number | undefined;
  invalid: boolean;
  onChange: (cm: number | undefined) => void;
  /** `height` on onboarding, `preferences-height` in Settings. */
  testIdPrefix: string;
}) {
  const [imperial, setImperial] = useState<{
    feet: number | null;
    inches: number | null;
  }>(() =>
    heightCm === undefined ? { feet: null, inches: null } : fromCentimetres(heightCm),
  );

  // Both screens render the message under this id, so the boxes can name it
  // without being told which screen they are on.
  const describedBy = invalid ? "height-error" : undefined;

  if (unitSystem === "metric") {
    return (
      <div className="row" style={{ gap: 8 }}>
        <NumberField
          aria-label="Height in centimetres"
          aria-invalid={invalid}
          aria-describedby={describedBy}
          decimal={false}
          nullable
          className="field"
          style={{ width: 88 }}
          data-testid={`${testIdPrefix}-cm`}
          value={heightCm ?? null}
          onChange={(value) => onChange(value ?? undefined)}
        />
        <span className="muted small">cm</span>
      </div>
    );
  }

  const write = (next: { feet: number | null; inches: number | null }): void => {
    // Twelve inches or more carry into feet, so 6 ft 14 in settles as 7 ft 2 in
    // rather than being refused or silently read as a different height. The
    // pair still describes the same height either way; only the boxes move.
    const carried =
      next.inches !== null && next.inches >= INCHES_PER_FOOT
        ? {
            feet: (next.feet ?? 0) + Math.floor(next.inches / INCHES_PER_FOOT),
            inches: next.inches % INCHES_PER_FOOT,
          }
        : next;

    setImperial(carried);
    onChange(
      carried.feet === null && carried.inches === null
        ? undefined
        : toCentimetres(carried.feet ?? 0, carried.inches ?? 0),
    );
  };

  return (
    <div className="row" style={{ gap: 8 }}>
      <NumberField
        aria-label="Height in feet"
        aria-invalid={invalid}
        aria-describedby={describedBy}
        decimal={false}
        nullable
        className="field"
        style={{ width: 64 }}
        data-testid={`${testIdPrefix}-feet`}
        value={imperial.feet}
        onChange={(value) => write({ ...imperial, feet: value })}
      />
      <span className="muted small">ft</span>
      <NumberField
        aria-label="Height in inches"
        aria-invalid={invalid}
        aria-describedby={describedBy}
        decimal={false}
        nullable
        className="field"
        style={{ width: 64 }}
        data-testid={`${testIdPrefix}-inches`}
        value={imperial.inches}
        onChange={(value) => write({ ...imperial, inches: value })}
      />
      <span className="muted small">in</span>
    </div>
  );
}
