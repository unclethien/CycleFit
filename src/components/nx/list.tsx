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

/**
 * A bordered box of rows, with its title in a grey header over them: the
 * world's main structural piece. A footer note sits under the box.
 */
export function Section({ title, footer, children, className, testId }: SectionProps) {
  return (
    <section className={className} data-testid={testId}>
      <div className="nx-box">
        {title && <h2 className="nx-box-head">{title}</h2>}
        {children}
      </div>
      {footer && <p className="nx-box-foot">{footer}</p>}
    </section>
  );
}

export type RowProps = {
  icon?: IconName | undefined;
  /** Any CSS colour, for the icon glyph. Defaults to the muted text colour. */
  iconTint?: string | undefined;
  title: ReactNode;
  subtitle?: ReactNode;
  value?: ReactNode;
  accessory?: "none" | "chevron" | "check";
  onClick?: () => void;
  /** A navigation row: renders a link. */
  href?: string;
  danger?: boolean | undefined;
  /** A button row that cannot be pressed; half opacity. */
  disabled?: boolean | undefined;
  /** A button row that toggles: whether it is on, read aloud as pressed. */
  pressed?: boolean | undefined;
  /** A button row that opens a dialog or sheet picker. */
  "aria-haspopup"?:
    "dialog" | "listbox" | "menu" | "grid" | "tree" | boolean | undefined;
  /** Whether the dialog or picker this row opens is currently open. */
  "aria-expanded"?: boolean | undefined;
  children?: ReactNode;
  className?: string;
  testId?: string | undefined;
  "aria-label"?: string;
  /** The message that says what is wrong with this row, read out with it. */
  "aria-describedby"?: string | undefined;
  /** Whether that message is an error the row must be put right for. */
  "aria-invalid"?: boolean | undefined;
};

/**
 * One row in a box. A real link when it navigates, a real button when it
 * acts, and a plain block otherwise, so the role always matches what a tap does.
 */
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
  disabled,
  pressed,
  "aria-haspopup": ariaHasPopup,
  "aria-expanded": ariaExpanded,
  children,
  className,
  testId,
  "aria-label": ariaLabel,
  "aria-describedby": ariaDescribedBy,
  "aria-invalid": ariaInvalid,
}: RowProps) {
  const shared = {
    className: className ? `nx-row ${className}` : "nx-row",
    "data-tappable": Boolean(href || onClick),
    "data-danger": danger || undefined,
    "data-testid": testId,
    "aria-label": ariaLabel,
    "aria-describedby": ariaDescribedBy,
    "aria-invalid": ariaInvalid,
  };
  const content = (
    <>
      {icon && (
        <span
          className="nx-row-icon"
          style={iconTint ? ({ "--nx-tint": iconTint } as CSSProperties) : undefined}
        >
          <Icon name={icon} />
        </span>
      )}
      <span className="nx-row-main">
        <span className="nx-row-title">{title}</span>
        {subtitle && <span className="nx-row-sub">{subtitle}</span>}
      </span>
      {children}
      {value != null && <span className="nx-row-value">{value}</span>}
      {accessory === "chevron" && <Icon name="chevronRight" />}
      {accessory === "check" && <Icon name="check" className="nx-row-mark" />}
    </>
  );

  if (href) {
    return (
      <Link href={href} {...shared}>
        {content}
      </Link>
    );
  }
  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        disabled={disabled}
        aria-pressed={pressed}
        aria-haspopup={ariaHasPopup}
        aria-expanded={ariaExpanded}
        {...shared}
      >
        {content}
      </button>
    );
  }
  return <div {...shared}>{content}</div>;
}
