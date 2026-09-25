"use client";

import type { KeyboardEvent } from "react";

import { Icon, type IconName } from "@/components/icon";

export type SegmentedOption<V extends string> = {
  value: V;
  label?: string;
  icon?: IconName;
};

export type SegmentedProps<V extends string> = {
  options: readonly SegmentedOption<V>[];
  value: V;
  onChange: (value: V) => void;
  className?: string;
  "aria-label"?: string;
  /** Stamps each cell `pick-<testId>-<value>`, like the app's other pickers. */
  testId?: string;
};

/**
 * A row of mutually exclusive choices in one bordered track; the chosen cell
 * is lifted onto the ground. Left and Right move the choice and the focus
 * together.
 */
export function Segmented<V extends string>({
  options,
  value,
  onChange,
  className,
  "aria-label": ariaLabel,
  testId,
}: SegmentedProps<V>) {
  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const by = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (by === undefined || options.length === 0) return;
    event.preventDefault();
    const at = Math.max(
      0,
      options.findIndex((o) => o.value === value),
    );
    const nextIndex = (at + by + options.length) % options.length;
    onChange(options[nextIndex]!.value);
    event.currentTarget.querySelectorAll("button")[nextIndex]?.focus();
  };

  return (
    <div
      className={className ? `nx-seg ${className}` : "nx-seg"}
      role="group"
      aria-label={ariaLabel}
      onKeyDown={move}
    >
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          aria-label={option.label === undefined ? option.value : undefined}
          data-testid={testId ? `pick-${testId}-${option.value}` : undefined}
          onClick={() => onChange(option.value)}
        >
          {option.icon && <Icon name={option.icon} />}
          {option.label && <span>{option.label}</span>}
        </button>
      ))}
    </div>
  );
}
