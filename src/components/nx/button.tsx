"use client";

import type { ButtonHTMLAttributes, Ref } from "react";

import { Icon, type IconName } from "@/components/icon";

export type ButtonVariant = "plain" | "primary" | "tinted" | "danger" | "ghost";
export type ButtonSize = "sm" | "xs";

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  ref?: Ref<HTMLButtonElement>;
  variant?: ButtonVariant;
  /** Smaller type; the target stays 44px tall. */
  size?: ButtonSize;
  icon?: IconName;
  trailingIcon?: IconName;
};

/**
 * A bordered box button. `primary` fills with the ramp; `tinted` is the
 * ramp's quiet background; `ghost` has no box until pressed.
 *
 * `type` defaults to "button", so a button inside a form never submits it by
 * accident; a submit button says so.
 */
export function Button({
  variant = "plain",
  size,
  icon,
  trailingIcon,
  className,
  type = "button",
  children,
  ...rest
}: ButtonProps) {
  const hasLabel = children !== undefined && children !== null && children !== false;
  return (
    <button
      type={type}
      className={className ? `nx-btn ${className}` : "nx-btn"}
      data-variant={variant}
      data-size={size}
      {...rest}
    >
      {icon && <Icon name={icon} />}
      {hasLabel && <span>{children}</span>}
      {trailingIcon && <Icon name={trailingIcon} />}
    </button>
  );
}
