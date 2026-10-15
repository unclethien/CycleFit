"use client";

import { useEffect, useRef } from "react";

import type { Feel } from "@/domain/progression/effort";
import { FEEL_WORDS } from "@/lib/workouts/set-summary";

/**
 * How a ticked set felt, as three plain taps in place of an effort number.
 *
 * The buttons are toggles (`aria-pressed`), not radios: nothing is chosen until
 * the lifter taps, and a tap on the chosen word does nothing. Taps switch and
 * never clear, so Right is the way back to neutral. Every tap is one durable
 * write the row files; this only draws the choice and reports it.
 */

const FEELS: readonly Feel[] = ["hard", "right", "easy"];

export function FeelTaps({
  setId,
  aboutId,
  value,
  disabled,
  focusOnOpen = false,
  onPick,
}: {
  setId: string;
  /** The row's hidden "exercise, set n" text, so the group says which set it rates. */
  aboutId: string;
  /** What the set already says, or null when nobody rated it. */
  value: Feel | null;
  disabled: boolean;
  /**
   * Moves focus into the line when it mounts, onto the chosen word or the first
   * one: a tap on the earlier row's word unmounted the button that held it.
   */
  focusOnOpen?: boolean;
  onPick: (feel: Feel) => void;
}) {
  const questionId = `feel-q-${setId}`;
  const group = useRef<HTMLDivElement>(null);

  // On mount only: a later pick must not pull focus back from wherever it went.
  useEffect(() => {
    if (!focusOnOpen) return;
    const buttons = group.current?.querySelectorAll<HTMLButtonElement>("button");
    const target =
      group.current?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]') ??
      buttons?.[0];
    target?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div
      ref={group}
      className="nx-feel"
      role="group"
      aria-labelledby={questionId}
      aria-describedby={aboutId}
      data-testid={`feel-${setId}`}
    >
      <p id={questionId} className="nx-feel-q">
        How did it feel?
      </p>
      <div className="nx-seg nx-feel-taps">
        {FEELS.map((feel) => (
          <button
            key={feel}
            type="button"
            aria-pressed={value === feel}
            data-testid={`feel-${setId}-${feel}`}
            disabled={disabled}
            onClick={() => onPick(feel)}
          >
            {FEEL_WORDS[feel]}
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * An earlier row's word, small and quiet; a tap opens that row's taps again so
 * a mis-tap an hour ago can still be switched.
 */
export function FeelWord({
  setId,
  aboutId,
  feel,
  onOpen,
}: {
  setId: string;
  aboutId: string;
  feel: Feel;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      className="nx-set-feelword"
      aria-label={`${FEEL_WORDS[feel]}, change how it felt`}
      aria-describedby={aboutId}
      data-testid={`feel-word-${setId}`}
      onClick={onOpen}
    >
      {FEEL_WORDS[feel]}
    </button>
  );
}
