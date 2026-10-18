"use client";

import { useEffect, useState } from "react";

/**
 * How long drafting a plan usually takes, which paces the bar.
 *
 * The production planner takes 75 to 90 seconds for a fresh plan or a rewrite,
 * so the bar reaches about nine tenths of the way over this long. A slower
 * model or a repaired call runs past it; the bar then creeps on and the words
 * say so.
 */
export const EXPECTED_DRAFT_SECONDS = 90;

/** The share of the bar the expected time fills; the rest waits for the draft. */
const EXPECTED_SHARE = 90;
/** How much further a draft that overruns can fill the bar; it never shows full. */
const OVERRUN_SHARE = 8;
const TICK_MS = 1_000;
/** How long a finished bar stays before it leaves, so completion can be seen. */
const FINISHED_HOLD_MS = 700;

/**
 * Percent of the bar after `elapsedSeconds` of drafting: it eases out to
 * `EXPECTED_SHARE` at the expected time, then closes on 98 without reaching
 * it. Only a draft arriving takes it to 100.
 */
export function draftingPercent(elapsedSeconds: number): number {
  const seconds = Math.max(0, elapsedSeconds);
  if (seconds <= EXPECTED_DRAFT_SECONDS) {
    const left = 1 - seconds / EXPECTED_DRAFT_SECONDS;
    return EXPECTED_SHARE * (1 - left * left);
  }
  const over = (seconds - EXPECTED_DRAFT_SECONDS) / EXPECTED_DRAFT_SECONDS;
  return EXPECTED_SHARE + OVERRUN_SHARE * (1 - Math.exp(-over));
}

function spokenElapsed(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  const unit = (count: number, word: string) =>
    `${String(count)} ${word}${count === 1 ? "" : "s"}`;
  if (minutes === 0) return unit(rest, "second");
  return rest === 0
    ? unit(minutes, "minute")
    : `${unit(minutes, "minute")} ${unit(rest, "second")}`;
}

/**
 * Where a draft is, as the screen asking for it knows it: not asked, waiting
 * for the planner, or arrived. A request that fails goes back to idle, which
 * takes the bar away without claiming a plan.
 */
export type DraftingState = "idle" | "drafting" | "drafted";

/** The bar's state for a request kept in a mutation: asked, or settled. */
export function draftingStateOf(request: {
  isPending: boolean;
  isSuccess: boolean;
}): DraftingState {
  return request.isPending ? "drafting" : request.isSuccess ? "drafted" : "idle";
}

type Phase = "idle" | "running" | "finished";

/**
 * A bar for the minute or two a plan takes to draft, in place of a button that
 * only says "Planning…".
 *
 * It is paced by time, not by the server: nothing reports how far the planner
 * has got, so the bar says only that it is working and, in words, how long that
 * usually takes. It never reaches the end by itself; once the draft has arrived
 * it fills, holds for a moment and leaves. Under `prefers-reduced-motion` the
 * world's rule drops the transition and the width steps once a second.
 */
export function DraftingProgress({
  state,
  className,
}: {
  state: DraftingState;
  className?: string;
}) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [elapsed, setElapsed] = useState(0);

  // Follows `state` during render, so the first frame of a draft already shows
  // the bar and never a gap before an effect runs.
  if (state === "drafting" && phase !== "running") {
    setPhase("running");
    setElapsed(0);
  } else if (state === "drafted" && phase === "running") {
    setPhase("finished");
  } else if (state === "idle" && phase !== "idle") {
    setPhase("idle");
  }

  useEffect(() => {
    if (phase !== "running") return;
    const startedAt = Date.now();
    const timer = setInterval(
      () => setElapsed(Math.floor((Date.now() - startedAt) / 1_000)),
      TICK_MS,
    );
    return () => clearInterval(timer);
  }, [phase]);

  useEffect(() => {
    if (phase !== "finished") return;
    const timer = setTimeout(() => {
      setPhase("idle");
      setElapsed(0);
    }, FINISHED_HOLD_MS);
    return () => clearTimeout(timer);
  }, [phase]);

  if (phase === "idle") return null;

  const finished = phase === "finished";
  const percent = finished ? 100 : draftingPercent(elapsed);
  const slow = elapsed >= EXPECTED_DRAFT_SECONDS;
  const valueText = finished
    ? "Plan drafted"
    : elapsed < 1
      ? "Just started"
      : `Drafting for ${spokenElapsed(elapsed)}`;

  return (
    <div
      className={className ? `nx-drafting ${className}` : "nx-drafting"}
      data-testid="drafting-progress"
      data-phase={phase}
    >
      <div
        className="nx-drafting-track"
        role="progressbar"
        aria-label="Drafting your plan"
        aria-busy={!finished}
        aria-valuetext={valueText}
        data-testid="drafting-progress-bar"
      >
        <div className="nx-drafting-fill" style={{ width: `${percent.toFixed(1)}%` }} />
      </div>
      <p
        role="status"
        className="nx-drafting-text"
        data-testid="drafting-progress-text"
      >
        {finished
          ? "Plan drafted"
          : slow
            ? "Taking a little longer than usual…"
            : "Drafting your plan · usually about a minute and a half"}
      </p>
    </div>
  );
}
