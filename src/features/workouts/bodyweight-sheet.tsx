/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/sheets.jsx `BwSheet` and `WeightInput`), licensed
 * AGPL-3.0-or-later; see NOTICE.md. Adapted: the big readout, ±0.1 discs,
 * chips and slider are openGym's; the write is CycleFit's check-in operation
 * through the offline queue.
 */
"use client";

import { useState } from "react";

import { Button, Slider } from "@/components/controls";
import { Icon } from "@/components/icon";
import { queueCheckin } from "@/features/today/checkin-operation";
import type { OfflineDb } from "@/lib/offline/db";
import type { SyncEngine } from "@/lib/offline/sync-engine";
import { BODYWEIGHT_RANGE, isBodyweightInRange } from "@/lib/workouts/checkin-form";
import { formatLoad, fromKilograms, toKilograms } from "@/lib/workouts/load-units";

/**
 * The weigh-in a bodyweight set needs (PRODUCT_SPEC §13).
 *
 * A bodyweight or assisted set records the body that moved, and a snapshot from
 * last week is not today's answer — so the first time a workout with such sets
 * opens on a day with no measurement, this asks once. It writes the same
 * `checkin` operation the Today sheet does (`queueCheckin`), so the applier
 * lands it in `bodyweight_entries` and every set completed afterwards picks it
 * up through `resolveKnownBodyweightKg`. Skipping is one tap, and it is a
 * choice with a consequence the button names: the sets then record the last
 * known weight, however old, because a bodyweight set with no body in it has
 * no volume at all. The prompt is not asked again until the next visit.
 *
 * The value is edited in the user's own unit and converted once, on save.
 */

/** What the readout starts at with nothing known, openGym's own default. */
const DEFAULT_KG = 70;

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
   * started from Stats has no bodyweight sets waiting on it and says so.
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

    // Refresh before closing, so the rows behind this sheet already know the
    // weight when the next set is completed.
    await engine?.refreshState();
    void engine?.triggerDrain();
    close();
  }

  return (
    <div data-testid="bodyweight-sheet">
      <h3>Quick weigh-in</h3>
      <div className="muted small">
        {subtitle ??
          "Today has bodyweight sets. Set your weight so they record what actually moved."}
      </div>

      <div className="bwstep">
        <button
          type="button"
          className="bw-pm"
          aria-label={`minus 0.1 ${unit}`}
          data-testid="bodyweight-minus"
          onClick={() => move(-0.1)}
        >
          <Icon name="minus" />
        </button>
        <div className="bw-read" data-testid="bodyweight-value">
          {formatLoad(value)}
          <span className="u"> {unit}</span>
        </div>
        <button
          type="button"
          className="bw-pm"
          aria-label={`plus 0.1 ${unit}`}
          data-testid="bodyweight-plus"
          onClick={() => move(0.1)}
        >
          <Icon name="plus" />
        </button>
      </div>
      <div className="chips" style={{ justifyContent: "center", margin: "8px 0" }}>
        {[-1, -0.5, 0.5, 1].map((delta) => (
          <button
            key={delta}
            type="button"
            className="chip"
            onClick={() => move(delta)}
          >
            {delta > 0 ? `+${delta}` : `−${Math.abs(delta)}`}
          </button>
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
        <p className="small err" data-testid="bodyweight-error">
          {error}
        </p>
      ) : null}

      <div style={{ height: 14 }} />
      <Button
        variant="primary"
        disabled={busy}
        data-testid="bodyweight-save"
        onClick={() => void save()}
      >
        Save
      </Button>
      <div style={{ height: 8 }} />
      <Button
        variant="ghost"
        className="dim"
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
  );
}

function clamp(value: number, range: { min: number; max: number }): number {
  return Math.max(range.min, Math.min(range.max, value));
}
