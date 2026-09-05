/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/components/ui.jsx `Stepper`), licensed AGPL-3.0-or-later; see
 * NOTICE.md. Adapted: typed props and an opt-in `nullable` for optional targets.
 */
"use client";

import { Icon } from "@/components/icon";

import { NumberField } from "./number-field";

export type StepperProps = {
  value: number | null | undefined;
  onChange: (value: number | null) => void;
  step?: number;
  decimal?: boolean;
  className?: string;
  /** A visible caption above the control. */
  label?: string;
  /** Names the field for assistive tech when a row title already shows the caption. */
  ariaLabel?: string;
  unit?: string;
  testId?: string;
  /** Clearing the field yields `null` instead of snapping to 0 — for optional targets. */
  nullable?: boolean;
};

export function Stepper({
  value,
  step = 1,
  onChange,
  decimal = true,
  className = "",
  label,
  ariaLabel,
  unit,
  testId,
  nullable = false,
}: StepperProps) {
  const set = (v: number) => onChange(Math.max(0, Math.round((v || 0) * 100) / 100));
  const current = Number(value) || 0;
  const inner = (
    <div className={className ? `stp ${className}` : "stp"} data-testid={testId}>
      <button type="button" onClick={() => set(current - step)} aria-label="Decrease">
        <Icon name="minus" />
      </button>
      <span className="val">
        <NumberField
          value={value}
          decimal={decimal}
          nullable={nullable}
          onChange={onChange}
          aria-label={ariaLabel ?? label}
          data-testid={testId ? `${testId}-value` : undefined}
        />
        {unit && <i>{unit}</i>}
      </span>
      <button type="button" onClick={() => set(current + step)} aria-label="Increase">
        <Icon name="plus" />
      </button>
    </div>
  );
  if (!label) return inner;
  return (
    <div className="stp-w">
      <span className="stp-l">{label}</span>
      {inner}
    </div>
  );
}
