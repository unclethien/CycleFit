/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/components/ui.jsx `Switch`), licensed AGPL-3.0-or-later; see
 * NOTICE.md. Adapted: typed props and pass-through attributes for labels and
 * test ids.
 */
"use client";

import type { ButtonHTMLAttributes } from "react";

export type SwitchProps = Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  "onChange" | "role" | "type"
> & {
  checked: boolean;
  onChange: (checked: boolean) => void;
};

export function Switch({
  checked,
  onChange,
  disabled,
  className = "",
  ...rest
}: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      className={`sw${checked ? " on" : ""}${className ? ` ${className}` : ""}`}
      onClick={() => onChange(!checked)}
      {...rest}
    >
      <span className="knob" />
    </button>
  );
}
