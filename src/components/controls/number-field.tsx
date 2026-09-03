/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/components/ui.jsx `NumberField`), licensed AGPL-3.0-or-later;
 * see NOTICE.md. Adapted: typed props; behaviour unchanged.
 */
"use client";

import { useState } from "react";
import type { InputHTMLAttributes } from "react";

export type NumberFieldProps = Omit<
  InputHTMLAttributes<HTMLInputElement>,
  "value" | "onChange" | "type" | "inputMode"
> & {
  value: number | null | undefined;
  onChange: (value: number | null) => void;
  /** Allow a fractional part (default). `false` keeps the field to whole numbers. */
  decimal?: boolean;
  /** Clearing the field yields `null` instead of snapping to 0. */
  nullable?: boolean;
};

// Numeric input accepting "," as decimal separator — iOS decimal keypads in many
// locales only offer a comma, and type="number" reports "" for it (value snaps to
// 0). Keeps a local string draft while focused so partial input like "33," survives.
// `nullable` is for fields where "nothing entered" and 0 mean different things (RIR: a
// logged 0 is a set taken to failure). Those clear back to null instead of snapping to 0.
export function NumberField({
  value,
  onChange,
  decimal = true,
  nullable = false,
  className = "",
  ...rest
}: NumberFieldProps) {
  // The draft carries the value it was committed as, so a value that changed
  // underneath it (a prefill, a sync) drops the stale draft on the next render.
  const [draft, setDraft] = useState<{ text: string; committed: number | null } | null>(
    null,
  );
  // null and undefined are the same "empty" here — a nullable field's key is dropped once cleared.
  if (draft !== null && draft.committed !== (value ?? null)) {
    setDraft(null);
  }
  const commit = (raw: string) => {
    let s = raw.replace(/,/g, ".").replace(/[^0-9.]/g, "");
    const i = s.indexOf(".");
    if (i !== -1) {
      s = decimal
        ? s.slice(0, i + 1) + s.slice(i + 1).replace(/\./g, "")
        : s.slice(0, i);
    }
    const n =
      s === "" || s === "." ? (nullable ? null : 0) : Math.max(0, Number.parseFloat(s));
    setDraft({ text: s, committed: n });
    onChange(n);
  };
  return (
    <input
      type="text"
      inputMode={decimal ? "decimal" : "numeric"}
      className={className ? `num ${className}` : "num"}
      value={draft?.text ?? value ?? ""}
      onFocus={(e) => e.target.select()}
      onChange={(e) => commit(e.target.value)}
      onBlur={() => setDraft(null)}
      {...rest}
    />
  );
}
