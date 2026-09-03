/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/components/ui.jsx `Check`), licensed AGPL-3.0-or-later; see
 * NOTICE.md. Adapted: typed props and pass-through attributes for labels and
 * test ids.
 */
"use client";

import type { ButtonHTMLAttributes } from "react";

import { Icon } from "@/components/icon";

export type CheckProps = Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  "onChange" | "role" | "type"
> & {
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** Painted diameter in px; the hit area stays 44px regardless. */
  size?: number;
};

export function Check({
  checked,
  onChange,
  className = "",
  size,
  style,
  ...rest
}: CheckProps) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      className={`chk${checked ? " on" : ""}${className ? ` ${className}` : ""}`}
      style={size ? { width: size, height: size, minHeight: size, ...style } : style}
      onClick={() => onChange(!checked)}
      {...rest}
    >
      <Icon name="check" />
    </button>
  );
}
