/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/components/ui.jsx `SelectRow`), licensed AGPL-3.0-or-later; see
 * NOTICE.md. Adapted: generic value type, the sheet store is imported directly
 * (no late binding), and a `testId` stamps each option `pick-<testId>-<value>`.
 */
"use client";

import { Icon, type IconName } from "@/components/icon";
import { openSheet, type SheetHandle } from "@/features/ui/sheet-store";

import { Row } from "./list";

export type SelectOption<V extends string> = {
  value: V;
  label: string;
  subtitle?: string;
};

export type SelectRowProps<V extends string> = {
  icon?: IconName;
  iconTint?: string;
  title: string;
  value: V;
  options: readonly SelectOption<V>[];
  onChange: (value: V) => void;
  sheetTitle?: string;
  testId?: string;
  /**
   * Tells the opener which sheet this row put on the screen.
   *
   * The option list is a sheet of its own, opened from inside whichever sheet
   * this row renders in, and it holds `onChange` for as long as it is up.
   * Closing the sheet around it removes that one id and leaves this one
   * standing, so an owner that has to be sure nothing can still write — the
   * cycle editor, while it makes a plan live — needs the handle for this one
   * too. Optional: a row nobody owns behaves exactly as before.
   */
  onOpenSheet?: ((handle: SheetHandle) => void) | undefined;
};

// Replaces <select>. A native select opens a system list that ignores the app's
// theme entirely — on dark mode it flashes a white sheet — and can't show more
// than a bare label per option. This opens our own sheet with a checkmark on the
// current value, which is also how iOS itself handles a long option list.
export function SelectRow<V extends string>({
  icon,
  iconTint,
  title,
  value,
  options,
  onChange,
  sheetTitle,
  testId,
  onOpenSheet,
}: SelectRowProps<V>) {
  const current = options.find((o) => o.value === value);
  const open = () => {
    const handle = openSheet((close) => (
      <>
        <h3>{sheetTitle || title}</h3>
        <div className="sect-b">
          {options.map((o) => (
            <button
              key={o.value}
              type="button"
              className="lrow tap"
              aria-pressed={o.value === value}
              data-testid={testId ? `pick-${testId}-${o.value}` : undefined}
              onClick={() => {
                close();
                onChange(o.value);
              }}
            >
              <span className="lrow-m">
                <span className="lrow-t">{o.label}</span>
                {o.subtitle && <span className="lrow-s">{o.subtitle}</span>}
              </span>
              {o.value === value && <Icon name="check" className="lrow-k" />}
            </button>
          ))}
        </div>
        <div style={{ height: 8 }} />
      </>
    ));
    onOpenSheet?.(handle);
  };
  return (
    <Row
      icon={icon}
      iconTint={iconTint}
      title={title}
      value={current ? current.label : value}
      accessory="chevron"
      onClick={open}
      testId={testId}
    />
  );
}
