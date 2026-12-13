"use client";

import { useId } from "react";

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
  /** Names the field for assistive tech when something else shows the caption. */
  ariaLabel?: string;
  unit?: string;
  testId?: string;
  /** Clearing the field gives `null` instead of 0, for optional targets. */
  nullable?: boolean;
};

/** Two decimals is finer than any plate or rep; it also rounds away 0.1 + 0.2. */
function tidy(n: number): number {
  return Math.max(0, Math.round(n * 100) / 100);
}

/**
 * Minus, the value, plus: the set logger's reps and weight control. The
 * buttons are 56px wide and 48px tall; the value in the middle is typed into
 * directly.
 */
export function Stepper({
  value,
  onChange,
  step = 1,
  decimal = true,
  className,
  label,
  ariaLabel,
  unit,
  testId,
  nullable = false,
}: StepperProps) {
  const captionId = useId();
  const base = Number(value) || 0;
  const fieldName = (ariaLabel ?? label)?.trim();
  const subject = fieldName
    ? fieldName.replace(/^[A-Z](?![A-Z])/, (char) => char.toLowerCase())
    : undefined;
  const decreaseLabel = subject ? `Decrease ${subject}` : "Decrease";
  const increaseLabel = subject ? `Increase ${subject}` : "Increase";
  const control = (
    <div
      className={className ? `nx-stepper ${className}` : "nx-stepper"}
      data-testid={testId}
    >
      <button
        type="button"
        aria-label={decreaseLabel}
        onClick={() => onChange(tidy(base - step))}
      >
        <Icon name="minus" />
      </button>
      <span className="nx-stepper-value">
        <NumberField
          value={value}
          onChange={onChange}
          decimal={decimal}
          nullable={nullable}
          aria-label={ariaLabel}
          aria-labelledby={ariaLabel === undefined && label ? captionId : undefined}
          data-testid={testId ? `${testId}-value` : undefined}
        />
        {unit && <i className="nx-stepper-unit">{unit}</i>}
      </span>
      <button
        type="button"
        aria-label={increaseLabel}
        onClick={() => onChange(tidy(base + step))}
      >
        <Icon name="plus" />
      </button>
    </div>
  );
  if (!label) return control;
  return (
    <div>
      <span className="nx-stepper-label" id={captionId}>
        {label}
      </span>
      {control}
    </div>
  );
}
