"use client";

import { useState } from "react";

import { Icon, type IconName } from "@/components/icon";
import { openSheet, useUiState, type SheetHandle } from "@/features/ui/sheet-store";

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
  /** Stamps each option `pick-<testId>-<value>`. */
  testId?: string;
  /**
   * Hands the opener the option sheet's handle. The option list is a sheet of
   * its own and holds `onChange` while it is up, so an owner that must be sure
   * nothing can still write (the cycle editor, while it makes a plan live)
   * needs this handle too.
   */
  onOpenSheet?: ((handle: SheetHandle) => void) | undefined;
};

/**
 * A row showing the current choice that opens the options in a sheet, with a
 * check on the current one. Used instead of a native select, whose system
 * list ignores the app's theme and can show only a bare label per option.
 */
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
  const [sheetId, setSheetId] = useState<number | null>(null);
  const { sheets } = useUiState();
  const open = sheetId !== null && sheets.some((sheet) => sheet.id === sheetId);
  const chosen = options.find((option) => option.value === value);

  const choose = () => {
    const handle = openSheet((close) => (
      <>
        <h3>{sheetTitle || title}</h3>
        <div className="nx-box">
          {options.map((option) => (
            <button
              key={option.value}
              type="button"
              className="nx-row"
              data-tappable="true"
              aria-pressed={option.value === value}
              data-testid={testId ? `pick-${testId}-${option.value}` : undefined}
              onClick={() => {
                close();
                onChange(option.value);
              }}
            >
              <span className="nx-row-main">
                <span className="nx-row-title">{option.label}</span>
                {option.subtitle && (
                  <span className="nx-row-sub">{option.subtitle}</span>
                )}
              </span>
              {option.value === value && <Icon name="check" className="nx-row-mark" />}
            </button>
          ))}
        </div>
      </>
    ));
    setSheetId(handle.id);
    onOpenSheet?.(handle);
  };

  return (
    <Row
      icon={icon}
      iconTint={iconTint}
      title={title}
      value={chosen ? chosen.label : value}
      accessory="chevron"
      onClick={choose}
      aria-haspopup="dialog"
      aria-expanded={open}
      testId={testId}
    />
  );
}
