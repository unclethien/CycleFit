"use client";

import { useState } from "react";

import { Icon } from "@/components/icon";
import { Button, Slider } from "@/components/nx";
import { queueCheckin } from "@/features/today/checkin-operation";
import type { OfflineDb } from "@/lib/offline/db";
import type { SyncEngine } from "@/lib/offline/sync-engine";
import { BODYWEIGHT_RANGE, isBodyweightInRange } from "@/lib/workouts/checkin-form";
import { formatLoad, fromKilograms, toKilograms } from "@/lib/workouts/load-units";

/**
 * The weigh-in a bodyweight set needs (PRODUCT_SPEC §13).
 *
 * A bodyweight or assisted set records the body that moved, and last week's
 * number is not today's, so a workout with such sets asks once on a day with
 * no measurement. It files the same `checkin` operation the Today sheet does
 * (`queueCheckin`), which lands in `bodyweight_entries`, and every set
 * completed afterwards picks it up through `resolveKnownBodyweightKg`.
 *
 * Skipping is one tap, and the button names what it means: the sets then use
 * the last known weight, however old, since a bodyweight set with no body in
 * it has no volume at all. The value is edited in the user's unit and
 * converted once, on save.
 */

/** Where the readout starts when nothing is known. */
const DEFAULT_KG = 70;

/** Coarser moves than the ±0.1 buttons, for a scale reading far from the start. */
const JUMPS = [-1, -0.5, 0.5, 1] as const;

export function BodyweightSheet({
  knownKg,
  unit,
  date,
  engine,
  db,
  subtitle,
  skipLabel,
  close,
}: {
  /** The last measurement, however old, as the starting point. */
  knownKg: number | null;
  unit: "kg" | "lb";
  /** The user's local calendar date the check-in is keyed on. */
  date: string;
  engine: SyncEngine | null;
  db: OfflineDb | null;
  /**
   * Why the sheet is open. The default is the logger's reason; a weigh-in
   * from Stats has no bodyweight sets waiting on it and says so.
   */
  subtitle?: string;
  /** What leaving without saving does, for the same reason. */
  skipLabel?: string;
  close: () => void;
}) {
  const range = BODYWEIGHT_RANGE[unit];
  const [value, setValue] = useState(() =>
    clamp(fromKilograms(knownKg ?? DEFAULT_KG, unit), range),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const move = (delta: number): void =>
    setValue((current) => clamp(Math.round((current + delta) * 10) / 10, range));

  async function save(): Promise<void> {
    if (busy) return;

    if (!isBodyweightInRange(value, unit)) {
      setError("That weight is out of range.");
      return;
    }

    if (db === null) {
      setError("This device cannot store a weigh-in offline.");
      return;
    }

    setBusy(true);
    setError(null);

    try {
      await queueCheckin(db, {
        date,
        bodyweightKg: Math.round(toKilograms(value, unit) * 100) / 100,
      });
    } catch {
      setError("This device could not store the weigh-in. Nothing was recorded.");
      setBusy(false);
      return;
    }

    // Re-read before closing, so the sets behind the sheet already know the
    // weight when the next one is completed.
    await engine?.refreshState();
    void engine?.triggerDrain();
    close();
  }

  return (
    <div className="grid gap-4" data-testid="bodyweight-sheet">
      <div>
        <h3>Quick weigh-in</h3>
        <p className="text-[length:var(--nx-fs-secondary)] leading-snug text-nx-muted">
          {subtitle ??
            "Today has bodyweight sets. Set your weight so they record what actually moved."}
        </p>
      </div>

      <div className="nx-stepper">
        <button
          type="button"
          aria-label={`minus 0.1 ${unit}`}
          data-testid="bodyweight-minus"
          onClick={() => move(-0.1)}
        >
          <Icon name="minus" />
        </button>
        <span className="nx-bw-read tabular-nums" data-testid="bodyweight-value">
          {formatLoad(value)}
          <span className="nx-stepper-unit"> {unit}</span>
        </span>
        <button
          type="button"
          aria-label={`plus 0.1 ${unit}`}
          data-testid="bodyweight-plus"
          onClick={() => move(0.1)}
        >
          <Icon name="plus" />
        </button>
      </div>

      <div className="grid grid-cols-4 gap-2">
        {JUMPS.map((delta) => (
          <Button
            key={delta}
            size="sm"
            className="tabular-nums"
            onClick={() => move(delta)}
          >
            {delta > 0 ? `+${delta}` : `−${Math.abs(delta)}`}
          </Button>
        ))}
      </div>

      <Slider
        value={value}
        min={range.min}
        max={range.max}
        step={0.5}
        onChange={(next) => setValue(clamp(next, range))}
        aria-label={`Bodyweight (${unit})`}
        aria-valuetext={`${formatLoad(value)} ${unit}`}
      />

      {error ? (
        <p className="nx-field-error" data-testid="bodyweight-error">
          {error}
        </p>
      ) : null}

      <div className="grid gap-2">
        <Button
          variant="primary"
          className="w-full"
          disabled={busy}
          data-testid="bodyweight-save"
          onClick={() => void save()}
        >
          Save
        </Button>
        <Button
          variant="ghost"
          className="w-full"
          disabled={busy}
          data-testid="bodyweight-skip"
          onClick={close}
        >
          {skipLabel ?? (
            <>
              Skip · keep{" "}
              {knownKg === null
                ? "none"
                : `${formatLoad(fromKilograms(knownKg, unit))} ${unit}`}
            </>
          )}
        </Button>
      </div>
    </div>
  );
}

function clamp(value: number, range: { min: number; max: number }): number {
  return Math.max(range.min, Math.min(range.max, value));
}
