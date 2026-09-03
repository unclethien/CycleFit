/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/components/ui.jsx `Section`, `Row`), licensed AGPL-3.0-or-later;
 * see NOTICE.md. Adapted: typed props, `Row` renders a real <button> only when
 * tappable and takes an `href` for a navigation row.
 */
"use client";

import Link from "next/link";
import type { CSSProperties, ReactNode } from "react";

import { Icon, type IconName } from "@/components/icon";

export type SectionProps = {
  title?: string;
  footer?: ReactNode;
  children: ReactNode;
  className?: string;
  testId?: string;
};

// The inset-grouped list is the app's main structural primitive: a titled
// section holding rows separated by hairlines that stop short of the leading
// edge, so the icon column reads as a continuous rail.
export function Section({
  title,
  footer,
  children,
  className = "",
  testId,
}: SectionProps) {
  return (
    <section className={className ? `sect ${className}` : "sect"} data-testid={testId}>
      {title && <h2 className="sect-t">{title}</h2>}
      <div className="sect-b">{children}</div>
      {footer && <p className="sect-f">{footer}</p>}
    </section>
  );
}

export type RowProps = {
  icon?: IconName | undefined;
  /** Any CSS colour; paints the icon tile. Defaults to the accent. */
  iconTint?: string | undefined;
  title: ReactNode;
  subtitle?: ReactNode;
  value?: ReactNode;
  accessory?: "none" | "chevron" | "check";
  onClick?: () => void;
  /** A navigation row: renders a link instead of a button. */
  href?: string;
  danger?: boolean;
  children?: ReactNode;
  className?: string;
  testId?: string | undefined;
  "aria-label"?: string;
};

export function Row({
  icon,
  iconTint,
  title,
  subtitle,
  value,
  accessory = "none",
  onClick,
  href,
  danger,
  children,
  className = "",
  testId,
  "aria-label": ariaLabel,
}: RowProps) {
  const tappable = Boolean(onClick || href);
  const rowClass = `lrow${tappable ? " tap" : ""}${danger ? " danger" : ""}${
    className ? ` ${className}` : ""
  }`;
  const body = (
    <>
      {icon && (
        <span
          className="lrow-i"
          style={iconTint ? ({ "--tint": iconTint } as CSSProperties) : undefined}
        >
          <Icon name={icon} />
        </span>
      )}
      <span className="lrow-m">
        <span className="lrow-t">{title}</span>
        {subtitle && <span className="lrow-s">{subtitle}</span>}
      </span>
      {children}
      {value != null && <span className="lrow-v">{value}</span>}
      {accessory === "chevron" && <Icon name="chevronRight" className="lrow-c" />}
      {accessory === "check" && <Icon name="check" className="lrow-k" />}
    </>
  );
  if (href) {
    return (
      <Link
        href={href}
        className={rowClass}
        data-testid={testId}
        aria-label={ariaLabel}
      >
        {body}
      </Link>
    );
  }
  if (onClick) {
    return (
      <button
        type="button"
        className={rowClass}
        onClick={onClick}
        data-testid={testId}
        aria-label={ariaLabel}
      >
        {body}
      </button>
    );
  }
  return (
    <div className={rowClass} data-testid={testId}>
      {body}
    </div>
  );
}
