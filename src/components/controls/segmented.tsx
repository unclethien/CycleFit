/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/components/ui.jsx `Segmented`), licensed AGPL-3.0-or-later; see
 * NOTICE.md. Adapted: generic value type, an `aria-label` for the group, arrow
 * keys that move the selection, and a `testId` that stamps each cell
 * `pick-<testId>-<value>` the way CycleFit's other pickers do.
 */
"use client";

import type { CSSProperties, KeyboardEvent } from "react";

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
  testId?: string;
};

// options: [{ value, label, icon? }]  — the selected pill slides between cells.
export function Segmented<V extends string>({
  options,
  value,
  onChange,
  className = "",
  "aria-label": ariaLabel,
  testId,
}: SegmentedProps<V>) {
  const i = Math.max(
    0,
    options.findIndex((o) => o.value === value),
  );
  const style = { "--n": options.length, "--i": i } as CSSProperties;

  // Left and right move the selection and the focus together, so a keyboard
  // user reads the control the way a native segmented control reads.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const delta = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (delta === 0 || options.length === 0) return;
    event.preventDefault();
    const next = options[(i + delta + options.length) % options.length]!;
    onChange(next.value);
    const cell = event.currentTarget.querySelectorAll("button")[options.indexOf(next)];
    cell?.focus();
  };
  return (
    <div
      className={className ? `seg ${className}` : "seg"}
      style={style}
      role="group"
      aria-label={ariaLabel}
      onKeyDown={onKeyDown}
    >
      <span className="seg-sel" aria-hidden="true" />
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          className={o.value === value ? "on" : ""}
          aria-pressed={o.value === value}
          aria-label={o.label === undefined ? o.value : undefined}
          data-testid={testId ? `pick-${testId}-${o.value}` : undefined}
          onClick={() => onChange(o.value)}
        >
          {o.icon && <Icon name={o.icon} />}
          {o.label && <span>{o.label}</span>}
        </button>
      ))}
    </div>
  );
}
