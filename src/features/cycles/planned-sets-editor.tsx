"use client";

import { Button, TextField } from "@/components/controls";
import {
  MAX_PRESCRIBED_SETS,
  plannedSetsSchema,
  type PlannedSets,
} from "@/domain/workouts/planned-set-prescription";

export function PlannedSetsEditor({
  value,
  count,
  onChange,
}: {
  value: PlannedSets | null | undefined;
  count: number | null | undefined;
  onChange: (value: PlannedSets | null) => void;
}) {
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
      <div className="sect">
        <h4>Individual set targets</h4>
        <p className="small dim">
          Optional. Enter an explicit sequence; the rep range is not converted into
          exact targets.
        </p>
        <Button
          variant="ghost"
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
          <p role="alert">
            Individual targets support up to 20 sets, including both sides within the
            logger&apos;s row limit.
          </p>
        ) : null}
      </div>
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
    <section className="sect" aria-label="Individual set targets">
      <h4>Individual set targets</h4>
      <p className="small dim">
        Give each set reps or seconds. Tempo: eccentric, bottom pause, concentric, top
        pause (3010; X means explosive concentric).
      </p>
      {value.items.map((item, index) => (
        <fieldset key={item.setNumber} className="sect">
          <legend>Set {item.setNumber}</legend>
          <label>
            Role{" "}
            <select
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
          <div className="row cfgrow">
            <label>
              Reps
              <TextField
                type="number"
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
            <label>
              Seconds
              <TextField
                type="number"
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
            <label>
              Tempo
              <TextField
                aria-label={`Set ${item.setNumber} tempo`}
                maxLength={4}
                placeholder="3010"
                value={item.tempo ?? ""}
                onChange={(event) =>
                  update(index, { tempo: event.target.value.toUpperCase() || null })
                }
              />
            </label>
          </div>
          {value.items.length > 1 ? (
            <Button
              variant="ghost"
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
        </fieldset>
      ))}
      {!parsed.success ? <p role="alert">{parsed.error.issues[0]?.message}</p> : null}
      <div className="row">
        <Button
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
