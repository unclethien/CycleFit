"use client";

import { useEffect, useRef } from "react";

import { Icon } from "@/components/icon";

/**
 * The day as a list, opened over the focused exercise: the one place to jump
 * to another exercise, change the order the workout is walked in, or set one
 * aside.
 *
 * It only reports what was tapped. The order is the screen's, so the screen
 * decides what a move or a skip does and re-draws this sheet from the result.
 * Skipped exercises sit at the end, where the walk reaches them last, and
 * "Undo" puts one back in its place.
 *
 * An arrow that has just moved its exercise to an end of the list goes
 * disabled under the finger; focus is carried to the other arrow, so the next
 * key press does not land on the page behind the sheet.
 */

export type WorkoutDayUnit = {
  /** Names the row's test ids: the log id of the unit's first exercise. */
  id: string;
  /** What the walk and the screen know the unit by. */
  key: string;
  title: string;
  /** `Superset A`, or nothing for a lone exercise. */
  kind: string | null;
  done: boolean;
  skipped: boolean;
  /** The exercise on screen now. */
  current: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
};

export function WorkoutDaySheet({
  units,
  onJump,
  onMove,
  onSkip,
}: {
  units: readonly WorkoutDayUnit[];
  onJump: (key: string) => void;
  onMove: (key: string, by: -1 | 1) => void;
  onSkip: (key: string, skipped: boolean) => void;
}) {
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const moved = useRef<{ key: string; by: -1 | 1 } | null>(null);

  const hold = (name: string) => (node: HTMLButtonElement | null) => {
    if (node === null) buttons.current.delete(name);
    else buttons.current.set(name, node);
  };

  useEffect(() => {
    const move = moved.current;
    moved.current = null;
    const unit = move === null ? undefined : units.find((one) => one.key === move.key);
    if (move === null || unit === undefined) return;

    const pressed = buttons.current.get(`${unit.id}:${move.by === -1 ? "up" : "down"}`);
    const active = document.activeElement;
    if (!pressed?.disabled || (active !== pressed && active !== document.body)) return;

    const other = buttons.current.get(`${unit.id}:${move.by === -1 ? "down" : "up"}`);
    (other && !other.disabled
      ? other
      : buttons.current.get(`${unit.id}:jump`)
    )?.focus();
  }, [units]);

  const moveUnit = (key: string, by: -1 | 1): void => {
    moved.current = { key, by };
    onMove(key, by);
  };

  return (
    <>
      <h3>Workout</h3>
      <p className="nx-sheet-sub">Tap one to go there. Skipped ones come last.</p>
      <ol className="nx-box nx-walk" data-testid="workout-day-sheet">
        {units.map((unit) => {
          const note = [unit.kind, unit.skipped ? "Skipped" : unit.done ? "Done" : null]
            .filter((part) => part !== null)
            .join(" · ");

          return (
            <li
              key={unit.key}
              className="nx-row nx-walk-row"
              aria-current={unit.current ? "step" : undefined}
              data-skipped={unit.skipped ? "true" : undefined}
              data-done={unit.done ? "true" : undefined}
              data-testid={`day-unit-${unit.id}`}
            >
              <button
                type="button"
                ref={hold(`${unit.id}:jump`)}
                className="nx-walk-main"
                data-testid={`day-jump-${unit.id}`}
                onClick={() => onJump(unit.key)}
              >
                <span className="nx-row-title">{unit.title}</span>
                {note === "" ? null : <span className="nx-row-sub">{note}</span>}
              </button>
              <button
                type="button"
                ref={hold(`${unit.id}:up`)}
                className="nx-iconbtn"
                aria-label={`Move ${unit.title} up`}
                disabled={!unit.canMoveUp}
                data-testid={`day-up-${unit.id}`}
                onClick={() => moveUnit(unit.key, -1)}
              >
                <Icon name="chevronUp" />
              </button>
              <button
                type="button"
                ref={hold(`${unit.id}:down`)}
                className="nx-iconbtn"
                aria-label={`Move ${unit.title} down`}
                disabled={!unit.canMoveDown}
                data-testid={`day-down-${unit.id}`}
                onClick={() => moveUnit(unit.key, 1)}
              >
                <Icon name="chevronDown" />
              </button>
              <button
                type="button"
                className="nx-walk-skip"
                aria-label={
                  unit.skipped ? `Put ${unit.title} back` : `Skip ${unit.title}`
                }
                data-testid={`day-skip-${unit.id}`}
                onClick={() => onSkip(unit.key, !unit.skipped)}
              >
                {unit.skipped ? "Undo" : "Skip"}
              </button>
            </li>
          );
        })}
      </ol>
    </>
  );
}
