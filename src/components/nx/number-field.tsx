"use client";

import { useState } from "react";
import type { InputHTMLAttributes } from "react";

export type NumberFieldProps = Omit<
  InputHTMLAttributes<HTMLInputElement>,
  "value" | "onChange" | "type" | "inputMode"
> & {
  value: number | null | undefined;
  onChange: (value: number | null) => void;
  /** Allow a fractional part (default). `false` keeps whole numbers. */
  decimal?: boolean;
  /** Clearing the field gives `null` instead of 0, for when empty and 0 differ. */
  nullable?: boolean;
};

/**
 * Reduces what was typed to a plain non-negative number string.
 *
 * A comma counts as the decimal point: many locales' iOS decimal keypads offer
 * only a comma, and `type="number"` reads "33,5" as nothing at all. Only the
 * first separator survives; a whole-number field drops everything after it.
 */
export function cleanNumberText(raw: string, decimal: boolean): string {
  const digits = raw.replace(/,/g, ".").replace(/[^\d.]/g, "");
  const point = digits.indexOf(".");
  if (point === -1) return digits;
  if (!decimal) return digits.slice(0, point);
  return `${digits.slice(0, point)}.${digits.slice(point + 1).replace(/\./g, "")}`;
}

function parseNumberText(text: string, nullable: boolean): number | null {
  if (text === "" || text === ".") return nullable ? null : 0;
  return Math.max(0, Number.parseFloat(text));
}

/**
 * A numeric text input for weights, reps and targets.
 *
 * While focused it shows what was typed ("33," stays "33." rather than
 * snapping to 33), and it forgets that draft on blur or as soon as the value
 * changes underneath it, from a prefill or a sync.
 */
export function NumberField({
  value,
  onChange,
  decimal = true,
  nullable = false,
  className,
  ...rest
}: NumberFieldProps) {
  const current = value ?? null;
  const [draft, setDraft] = useState<{ text: string; for: number | null } | null>(null);
  const liveDraft = draft !== null && draft.for === current ? draft.text : null;
  if (draft !== null && liveDraft === null) setDraft(null);

  return (
    <input
      type="text"
      inputMode={decimal ? "decimal" : "numeric"}
      className={className}
      value={liveDraft ?? (current === null ? "" : String(current))}
      onFocus={(event) => event.target.select()}
      onChange={(event) => {
        const text = cleanNumberText(event.target.value, decimal);
        const next = parseNumberText(text, nullable);
        setDraft({ text, for: next });
        onChange(next);
      }}
      onBlur={() => setDraft(null)}
      {...rest}
    />
  );
}
