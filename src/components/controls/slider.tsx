/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/components/ui.jsx `Slider`), licensed AGPL-3.0-or-later; see
 * NOTICE.md. Adapted: typed props and an `aria-label`; behaviour unchanged.
 */
"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent } from "react";

export type SliderProps = {
  value: number;
  min?: number;
  max?: number;
  step?: number;
  onChange: (value: number) => void;
  className?: string;
  "aria-label"?: string;
  "aria-valuetext"?: string;
  testId?: string;
};

// Pointer-driven so the fill, track and thumb are all ours — no ::-webkit-*
// pseudo-elements, which is the only way the control looks identical on every
// platform and can pick up the accent colour.
export function Slider({
  value,
  min = 0,
  max = 100,
  step = 1,
  onChange,
  className = "",
  "aria-label": ariaLabel,
  "aria-valuetext": ariaValueText,
  testId,
}: SliderProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState(false);
  const pct = Math.min(100, Math.max(0, ((value - min) / (max - min)) * 100));

  const posToValue = useCallback(
    (clientX: number) => {
      const el = ref.current;
      if (!el) return value;
      const r = el.getBoundingClientRect();
      const f = Math.min(1, Math.max(0, (clientX - r.left) / r.width));
      const raw = min + f * (max - min);
      const snapped = Math.round(raw / step) * step;
      // step can be fractional (0.1) — round away binary noise
      return Math.min(max, Math.max(min, Math.round(snapped * 1000) / 1000));
    },
    [min, max, step, value],
  );

  useEffect(() => {
    if (!drag) return;
    const move = (e: globalThis.PointerEvent) => {
      e.preventDefault();
      onChange(posToValue(e.clientX));
    };
    const up = () => setDrag(false);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
  }, [drag, onChange, posToValue]);

  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    const d =
      e.key === "ArrowRight" || e.key === "ArrowUp"
        ? step
        : e.key === "ArrowLeft" || e.key === "ArrowDown"
          ? -step
          : 0;
    if (!d) return;
    e.preventDefault();
    onChange(Math.min(max, Math.max(min, Math.round((value + d) * 1000) / 1000)));
  };

  const down = (e: PointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setDrag(true);
    onChange(posToValue(e.clientX));
  };

  return (
    <div
      ref={ref}
      className={`sld${drag ? " dragging" : ""}${className ? ` ${className}` : ""}`}
      role="slider"
      tabIndex={0}
      aria-label={ariaLabel}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuetext={ariaValueText}
      data-nodrag /* keeps the sheet from swipe-dismissing */
      data-testid={testId}
      onKeyDown={key}
      onPointerDown={down}
    >
      <span className="sld-track">
        <span className="sld-fill" style={{ width: `${pct}%` }} />
      </span>
      <span className="sld-knob" style={{ left: `${pct}%` }} />
    </div>
  );
}
