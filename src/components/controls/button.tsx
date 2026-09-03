/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/components/ui.jsx `Button`), licensed AGPL-3.0-or-later; see
 * NOTICE.md. Adapted: typed variants, `type="button"` by default so a button
 * inside a form never submits it by accident.
 */
"use client";

import type { ButtonHTMLAttributes } from "react";

import { Icon, type IconName } from "@/components/icon";

export type ButtonVariant = "plain" | "primary" | "tinted" | "danger" | "ghost";
export type ButtonSize = "sm" | "xs";

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: IconName;
  trailingIcon?: IconName;
};

export function Button({
  variant = "plain",
  size,
  icon,
  trailingIcon,
  children,
  className = "",
  type = "button",
  ...rest
}: ButtonProps) {
  return (
    <button
      type={type}
      className={`btn ${variant}${size ? ` ${size}` : ""}${className ? ` ${className}` : ""}`}
      {...rest}
    >
      {icon && <Icon name={icon} />}
      {children !== undefined && children !== null && children !== false && (
        <span>{children}</span>
      )}
      {trailingIcon && <Icon name={trailingIcon} />}
    </button>
  );
}
