"use client";

import type { ButtonHTMLAttributes } from "react";

import { Icon } from "@/components/icon";

export type CheckProps = Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  "onChange" | "role" | "type"
> & {
  checked: boolean;
  onChange: (checked: boolean) => void;
};

/**
 * The set-done check: a 24px box inside a 44px target, filled with the ramp
 * once checked. A button with the checkbox role rather than an input, so it
 * looks the same on every platform.
 */
export function Check({ checked, onChange, className, ...rest }: CheckProps) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      className={className ? `nx-check ${className}` : "nx-check"}
      onClick={() => onChange(!checked)}
      {...rest}
    >
      <span className="nx-check-box" aria-hidden="true">
        {checked ? <Icon name="check" /> : null}
      </span>
    </button>
  );
}
