"use client";

import { useState } from "react";

import {
  formatRest,
  restAnchorFor,
  restStateAt,
  type RestAnchor,
  type RestState,
} from "@/lib/workouts/rest-timer";
import type {
  SnapshotActiveSessionPayload,
  SnapshotTodayPlanPayload,
} from "@/lib/workouts/snapshot";

/**
 * The rest between sets: the rule for whether one is owed, and the markup for
 * saying so.
 *
 * Split into a hook and a presentational half because `TimerBar` owns the
 * sticky bar and has to know whether rest is showing BEFORE it decides to draw
 * a bar at all — an empty bordered box at the top of a workout is worse than no
 * bar. The hook answers that question; the component renders the answer.
 *
 * Nothing here counts down, and the clock is not held here either. Every redraw
 * asks `rest-timer.ts` what the clock says, so a tick that iOS never delivered
 * costs a redraw and not a second (PWA.md §3). `now` arrives from `TimerBar`,
 * which owns the single tick the whole bar shares.
 */

const ADJUST_SECONDS = 15;

/**
 * The user's changes to the rest they are currently taking.
 *
 * Keyed on the set AND the instant it was completed at, which is two guards in
 * one. The id alone is not enough — the same set can be completed twice (the
 * partial-drain window in `OFFLINE_SYNC.md` §6 produces exactly that), and a
 * skip left over from the first would swallow the second rest. The instant
 * alone is not enough either, since two sets can be completed in the same
 * millisecond. Epoch milliseconds rather than the ISO text, because the same
 * instant arrives as a device-minted string before a drain and as the server's
 * own formatting after one.
 *
 * Held in component state and nowhere durable, so iOS discarding a backgrounded
 * page loses it: a restart falls back to the original completion, and a skip
 * comes back. That is a conservative fallback rather than a correct answer —
 * the timer under-reports rather than over-reports, and one tap fixes either —
 * and it is the price of not inventing durable state that `OFFLINE_SYNC.md`
 * does not sanction for something the user can redo in a second.
 */
type RestOverride = {
  key: string;
  addedSeconds: number;
  startedAtMs: number | null;
  skipped: boolean;
};

const overrideKey = (anchor: RestAnchor): string =>
  `${anchor.setId}:${anchor.completedAtMs}`;

/** What `TimerBar` needs to decide whether to draw a bar, and what to put in it. */
export type RestTimerView = {
  showing: boolean;
  state: RestState | null;
  /** The adjustment in force, so the adjust buttons move from it rather than from zero. */
  addedSeconds: number;
  change: (patch: Partial<Omit<RestOverride, "key">>) => void;
};

export function useRestTimer({
  session,
  plan,
  defaultRestSeconds,
  now,
}: {
  session: SnapshotActiveSessionPayload;
  plan: SnapshotTodayPlanPayload | null;
  defaultRestSeconds: number;
  now: number;
}): RestTimerView {
  const [override, setOverride] = useState<RestOverride | null>(null);

  const anchor = restAnchorFor({ session, plan, defaultRestSeconds });

  /**
   * An override only applies to the rest it was made against.
   *
   * Compared during render rather than cleared in an effect: completing the
   * next set must not leave one frame in which the previous set's skip is still
   * suppressing the new rest.
   */
  const applied =
    anchor !== null && override?.key === overrideKey(anchor) ? override : null;

  const state =
    anchor === null
      ? null
      : restStateAt({
          anchor,
          now,
          addedSeconds: applied?.addedSeconds ?? 0,
          startedAtMs: applied?.startedAtMs ?? null,
        });

  const showing = state !== null && !state.isStale && applied?.skipped !== true;

  const change = (patch: Partial<Omit<RestOverride, "key">>): void => {
    if (anchor === null) return;

    setOverride({
      key: overrideKey(anchor),
      addedSeconds: applied?.addedSeconds ?? 0,
      startedAtMs: applied?.startedAtMs ?? null,
      skipped: applied?.skipped ?? false,
      ...patch,
    });
  };

  return { showing, state, addedSeconds: applied?.addedSeconds ?? 0, change };
}

/** The rest as the bar shows it. Rendered only when `useRestTimer` says so. */
export function RestTimerContent({
  state,
  change,
  addedSeconds,
}: {
  state: RestState;
  change: RestTimerView["change"];
  addedSeconds: number;
}) {
  return (
    <div className="flex flex-col gap-2" data-testid="rest-timer">
      <div className="flex items-baseline justify-between">
        {/*
          Announced, while the number beside it is not. The label changes twice
          in a rest — once when it starts and once when it ends — and those are
          the two things worth interrupting someone for. Putting `aria-live` on
          the section instead would have VoiceOver read a new number every
          second for the length of the rest, over the top of whatever else the
          user is doing.
        */}
        <span className="text-sm text-[var(--color-ink-muted)]" aria-live="polite">
          {state.isOver ? "Rest over" : "Rest"}
        </span>
        <span
          className="text-2xl font-semibold tabular-nums"
          data-testid="rest-remaining"
        >
          {state.isOver
            ? `+${formatRest(state.overrunSeconds)}`
            : formatRest(state.remainingSeconds)}
        </span>
      </div>

      <div className="flex items-center gap-2">
        <button
          type="button"
          data-testid="rest-subtract"
          className="min-h-11 flex-1 rounded-lg border border-[var(--color-border-subtle)] text-sm"
          onClick={() => change({ addedSeconds: addedSeconds - ADJUST_SECONDS })}
        >
          −{ADJUST_SECONDS}s
        </button>
        <button
          type="button"
          data-testid="rest-add"
          className="min-h-11 flex-1 rounded-lg border border-[var(--color-border-subtle)] text-sm"
          onClick={() => change({ addedSeconds: addedSeconds + ADJUST_SECONDS })}
        >
          +{ADJUST_SECONDS}s
        </button>
        <button
          type="button"
          data-testid="rest-restart"
          className="min-h-11 flex-1 rounded-lg border border-[var(--color-border-subtle)] text-sm"
          // An instant, not a reset counter: a restart is as immune to a
          // suspended tab as the original completion was.
          onClick={() => change({ startedAtMs: Date.now(), skipped: false })}
        >
          Restart
        </button>
        <button
          type="button"
          data-testid="rest-skip"
          className="min-h-11 flex-1 rounded-lg border border-[var(--color-border-subtle)] text-sm"
          onClick={() => change({ skipped: true })}
        >
          Skip
        </button>
      </div>
    </div>
  );
}
