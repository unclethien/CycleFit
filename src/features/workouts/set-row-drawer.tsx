"use client";

import { Icon } from "@/components/icon";
import { FIELD_HEADINGS, type Draft } from "@/features/workouts/set-row-fields";
import type { EntryUnit } from "@/lib/workouts/load-units";
import type { MeasuredField } from "@/lib/workouts/set-entry";

/**
 * Weight and reps side by side, under the open line only, so choosing a
 * field never needs a focused input. Every set's buttons stay mounted so a
 * closed line keeps its controls in the tree; `hidden` takes the others out
 * of sight and out of the tab order. A measured cell with nothing in it has
 * nothing to step from, so its stepper waits for a value instead of
 * inventing one from zero.
 *
 * An empty weight on a loaded lift is the one exception to waiting silently:
 * its place holds a button that says what is missing ("Add kg") and opens the
 * weight cell with the number pad. Still no number is invented for it.
 */
export function SetStepperDrawer({
  open,
  steppers,
  draft,
  unit,
  aboutId,
  busy,
  labelFor,
  testIdFor,
  onMove,
  addLabelFor,
  onAdd,
}: {
  open: boolean;
  /** The measurements that get −/+ buttons. */
  steppers: readonly MeasuredField[];
  draft: Draft;
  unit: EntryUnit;
  /** The hidden description of the line the buttons are read against. */
  aboutId: string;
  busy: boolean;
  labelFor: (field: MeasuredField) => string;
  testIdFor: (field: MeasuredField) => string;
  onMove: (field: MeasuredField, direction: 1 | -1) => void;
  /** The words for an empty field's add button; null leaves the field to wait. */
  addLabelFor?: (field: MeasuredField) => string | null;
  /** Opens the empty field for typing. */
  onAdd?: () => void;
}) {
  return (
    <div className="nx-set-drawer" hidden={!open}>
      {steppers.map((field) => {
        const addLabel = draft[field] === "" ? (addLabelFor?.(field) ?? null) : null;
        return addLabel !== null ? (
          <button
            key={field}
            type="button"
            className="nx-set-add"
            data-testid={`${testIdFor(field)}-add`}
            aria-describedby={aboutId}
            disabled={busy}
            onClick={onAdd}
          >
            <Icon name="plus" />
            <span>{addLabel}</span>
          </button>
        ) : (
          <div key={field} className="nx-stepper" hidden={draft[field] === ""}>
            <button
              type="button"
              aria-label={`${labelFor(field)} down`}
              data-testid={`${testIdFor(field)}-down`}
              aria-describedby={aboutId}
              disabled={busy}
              onClick={() => onMove(field, -1)}
            >
              <Icon name="minus" />
            </button>
            <span className="nx-set-what" aria-hidden="true">
              {FIELD_HEADINGS[field](unit)}
            </span>
            <button
              type="button"
              aria-label={`${labelFor(field)} up`}
              data-testid={`${testIdFor(field)}-up`}
              aria-describedby={aboutId}
              disabled={busy}
              onClick={() => onMove(field, 1)}
            >
              <Icon name="plus" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
