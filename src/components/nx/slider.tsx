"use client";

import { useRef } from "react";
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

/** Three decimals is past any step the app uses; it rounds away float noise. */
const settle = (n: number) => Math.round(n * 1000) / 1000;

/**
 * A horizontal value picker drawn entirely in the world (no native range
 * input, whose track and thumb every browser paints its own way).
 *
 * The pointer is captured on press, so a drag keeps steering the value even
 * when the finger leaves the track. Arrow keys move one step; Home and End
 * jump to the bounds.
 */
export function Slider({
  value,
  min = 0,
  max = 100,
  step = 1,
  onChange,
  className,
  "aria-label": ariaLabel,
  "aria-valuetext": ariaValueText,
  testId,
}: SliderProps) {
  const track = useRef<HTMLSpanElement>(null);
  const clamp = (n: number) => Math.min(max, Math.max(min, settle(n)));
  const share = max > min ? Math.min(1, Math.max(0, (value - min) / (max - min))) : 0;

  const valueAt = (clientX: number) => {
    const box = track.current?.getBoundingClientRect();
    if (!box || box.width === 0) return value;
    const along = Math.min(1, Math.max(0, (clientX - box.left) / box.width));
    return clamp(Math.round((min + along * (max - min)) / step) * step);
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    event.currentTarget.setPointerCapture?.(event.pointerId);
    onChange(valueAt(event.clientX));
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!event.currentTarget.hasPointerCapture?.(event.pointerId)) return;
    onChange(valueAt(event.clientX));
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Home") {
      event.preventDefault();
      onChange(min);
      return;
    }
    if (event.key === "End") {
      event.preventDefault();
      onChange(max);
      return;
    }
    const by = { ArrowRight: step, ArrowUp: step, ArrowLeft: -step, ArrowDown: -step }[
      event.key
    ];
    if (by === undefined) return;
    event.preventDefault();
    onChange(clamp(value + by));
  };

  return (
    <div
      className={className ? `nx-slider ${className}` : "nx-slider"}
      role="slider"
      tabIndex={0}
      aria-label={ariaLabel}
      aria-valuenow={value}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuetext={ariaValueText}
      // A sheet must not read a drag on the slider as a swipe to close.
      data-nodrag
      data-testid={testId}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onKeyDown={onKeyDown}
    >
      <span className="nx-slider-track" ref={track}>
        <span className="nx-slider-fill" style={{ width: `${share * 100}%` }} />
        <span className="nx-slider-knob" style={{ left: `${share * 100}%` }} />
      </span>
    </div>
  );
}
