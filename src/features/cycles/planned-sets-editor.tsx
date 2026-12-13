"use client";

import { Button, TextField } from "@/components/nx";
import {
  MAX_PRESCRIBED_SETS,
  plannedSetsSchema,
  type PlannedSets,
} from "@/domain/workouts/planned-set-prescription";
import type { PlannedTargetKind } from "@/domain/workouts/planned-targets";

export function PlannedSetsEditor({
  value,
  count,
  kinds,
  onChange,
}: {
  value: PlannedSets | null | undefined;
  count: number | null | undefined;
  /**
   * The target kinds the exercise's set row records. A set shows only those
   * fields, plus one that already holds a value so it can be cleared.
   * Undefined while the exercise is unknown, which shows both.
   */
  kinds?: readonly PlannedTargetKind[] | undefined;
  onChange: (value: PlannedSets | null) => void;
}) {
  const offers = (kind: PlannedTargetKind) =>
    kinds === undefined || kinds.includes(kind);
  function blank(setNumber: number): PlannedSets["items"][number] {
    return {
      setNumber,
      role: "working",
      reps: null,
      durationSeconds: null,
      tempo: null,
    };
  }
  if (!value)
    return (
      <section className="grid gap-2">
        <h4 className="nx-sheet-head">Individual set targets</h4>
        <p className="nx-sheet-note">
          Optional. Enter an explicit sequence; the rep range is not converted into
          exact targets.
        </p>
        <Button
          variant="tinted"
          size="sm"
          icon="plus"
          className="justify-self-start"
          disabled={(count ?? 1) > MAX_PRESCRIBED_SETS}
          onClick={() =>
            onChange({
              version: 1,
              items: Array.from({ length: count ?? 1 }, (_, index) => blank(index + 1)),
            })
          }
        >
          Set individual targets
        </Button>
        {(count ?? 1) > MAX_PRESCRIBED_SETS ? (
          <p className="nx-field-error" role="alert">
            Individual targets support up to 20 sets, including both sides within the
            logger&apos;s row limit.
          </p>
        ) : null}
      </section>
    );
  const parsed = plannedSetsSchema.safeParse(value);
  function update(index: number, patch: Partial<PlannedSets["items"][number]>) {
    if (!value) return;
    onChange({
      ...value,
      items: value.items.map((item, i) => (i === index ? { ...item, ...patch } : item)),
    });
  }
  const number = (text: string) => (text === "" ? null : Number(text));
  return (
    <section className="grid gap-3" aria-label="Individual set targets">
      <h4 className="nx-sheet-head">Individual set targets</h4>
      <p className="nx-sheet-note">
        {offers("reps") && offers("time")
          ? "Give each set reps or seconds. "
          : offers("time")
            ? "Give each set its seconds. "
            : "Give each set its reps. "}
        {offers("reps")
          ? "Tempo: eccentric, bottom pause, concentric, top pause (3010; X means explosive concentric)."
          : null}
      </p>
      {value.items.map((item, index) => {
        const showReps = offers("reps") || item.reps !== null || item.tempo !== null;
        const showSeconds = offers("time") || item.durationSeconds !== null;
        return (
          <fieldset key={item.setNumber} className="nx-box nx-plannedset">
            <legend className="nx-box-head">Set {item.setNumber}</legend>
            <div className="nx-form">
              <label className="nx-field">
                <span className="nx-field-label">Role</span>
                <select
                  className="nx-input"
                  aria-label={`Set ${item.setNumber} role`}
                  value={item.role}
                  onChange={(event) =>
                    update(index, { role: event.target.value as "warmup" | "working" })
                  }
                >
                  <option value="working">Working</option>
                  <option value="warmup">Warm-up</option>
                </select>
              </label>
              <div
                className={
                  [showReps, showSeconds, showReps].filter(Boolean).length === 3
                    ? "grid grid-cols-3 gap-2"
                    : "grid grid-cols-2 gap-2"
                }
              >
                {showReps ? (
                  <label className="nx-field">
                    <span className="nx-field-label">Reps</span>
                    <TextField
                      type="number"
                      inputMode="numeric"
                      min={0}
                      max={10000}
                      aria-label={`Set ${item.setNumber} reps`}
                      value={item.reps ?? ""}
                      onChange={(event) =>
                        update(index, {
                          reps: number(event.target.value),
                          durationSeconds: null,
                        })
                      }
                    />
                  </label>
                ) : null}
                {showSeconds ? (
                  <label className="nx-field">
                    <span className="nx-field-label">Seconds</span>
                    <TextField
                      type="number"
                      inputMode="numeric"
                      min={0}
                      max={86400}
                      aria-label={`Set ${item.setNumber} seconds`}
                      value={item.durationSeconds ?? ""}
                      onChange={(event) =>
                        update(index, {
                          durationSeconds: number(event.target.value),
                          reps: null,
                          tempo: null,
                        })
                      }
                    />
                  </label>
                ) : null}
                {showReps ? (
                  <label className="nx-field">
                    <span className="nx-field-label">Tempo</span>
                    <TextField
                      aria-label={`Set ${item.setNumber} tempo`}
                      maxLength={4}
                      placeholder="3010"
                      value={item.tempo ?? ""}
                      onChange={(event) =>
                        update(index, {
                          tempo: event.target.value.toUpperCase() || null,
                        })
                      }
                    />
                  </label>
                ) : null}
              </div>
              {value.items.length > 1 ? (
                <Button
                  variant="ghost"
                  size="sm"
                  icon="trash"
                  className="justify-self-start"
                  onClick={() =>
                    onChange({
                      ...value,
                      items: value.items
                        .filter((_, i) => i !== index)
                        .map((set, i) => ({ ...set, setNumber: i + 1 })),
                    })
                  }
                >
                  Remove set {item.setNumber}
                </Button>
              ) : null}
            </div>
          </fieldset>
        );
      })}
      {!parsed.success ? (
        <p className="nx-field-error" role="alert">
          {parsed.error.issues[0]?.message}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          icon="plus"
          disabled={value.items.length >= MAX_PRESCRIBED_SETS}
          onClick={() =>
            onChange({
              ...value,
              items: [...value.items, blank(value.items.length + 1)],
            })
          }
        >
          Add prescribed set
        </Button>
        <Button variant="ghost" onClick={() => onChange(null)}>
          Clear individual targets
        </Button>
      </div>
    </section>
  );
}
