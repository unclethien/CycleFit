"use client";

import type { ButtonHTMLAttributes } from "react";

export type SwitchProps = Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  "onChange" | "role" | "type"
> & {
  checked: boolean;
  onChange: (checked: boolean) => void;
};

/** An on/off toggle; the track fills with the ramp when on. */
export function Switch({ checked, onChange, className, ...rest }: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      className={className ? `nx-switch ${className}` : "nx-switch"}
      onClick={() => onChange(!checked)}
      {...rest}
    >
      <span className="nx-switch-track" aria-hidden="true">
        <span className="nx-switch-knob" />
      </span>
    </button>
  );
}
