/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/components/RestTimer.jsx), licensed AGPL-3.0-or-later; see
 * NOTICE.md. Adapted: the bar body (label, clock, progress line, ±15 s,
 * restart and skip) is openGym's markup; the timing behind it is CycleFit's
 * timestamp-based rest timer, which never counts down.
 */
"use client";

import { useEffect, useState } from "react";

import { Button } from "@/components/controls";

import { scheduleRestNotification, topicRemembered } from "@/lib/push/client";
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

  /**
   * The instant this rest is due, or null when none is being taken.
   *
   * Derived rather than held: the same timestamps the bar renders from, so the
   * notification and the clock can never disagree about when the rest ends.
   */
  const deadlineMs =
    anchor === null || state === null || !showing
      ? null
      : (applied?.startedAtMs ?? anchor.completedAtMs) + state.totalSeconds * 1000;

  /**
   * Hands the deadline to the service worker so a locked screen can still say
   * the rest is over (docs/PWA.md "Web Push").
   *
   * The preference is read from this device's mirror rather than fetched: the
   * workout screen must answer with no network, and a browser with rest
   * notifications on has necessarily saved them from the settings screen. The
   * worker suppresses the notification if a window is visible at the deadline,
   * so nothing fires over the top of the bar that is already showing it.
   */
  useEffect(() => {
    if (deadlineMs === null || !topicRemembered("rest_complete")) return;
    scheduleRestNotification(deadlineMs, "Rest is over");
  }, [deadlineMs]);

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

/**
 * The rest as the bar shows it. Rendered only when `useRestTimer` says so.
 *
 * openGym's rest bar (DESIGN_SYSTEM.md §4): the clock and progress bar on the
 * top row, the controls on their own row so three buttons and a clock never
 * fight for one phone-width line. The label is announced, the number is not.
 */
export function RestTimerContent({
  state,
  change,
  addedSeconds,
}: {
  state: RestState;
  change: RestTimerView["change"];
  addedSeconds: number;
}) {
  const progress = state.isOver
    ? 0
    : Math.max(0, Math.min(100, (state.remainingSeconds / state.totalSeconds) * 100));
  return (
    <div className="contents" data-testid="rest-timer">
      {/*
        Announced, while the number beside it is not. The label changes twice
        in a rest — once when it starts and once when it ends — and those are
        the two things worth interrupting someone for. Putting `aria-live` on
        the section instead would have VoiceOver read a new number every
        second for the length of the rest, over the top of whatever else the
        user is doing.
      */}
      <div className="lbl" aria-live="polite">
        {state.isOver ? "Rest over" : "Rest"}
      </div>
      <div className="head">
        <div className="t" data-testid="rest-remaining">
          {state.isOver
            ? `+${formatRest(state.overrunSeconds)}`
            : formatRest(state.remainingSeconds)}
        </div>
        <div className="bar">
          <i style={{ width: `${progress}%` }} />
        </div>
      </div>

      <div className="acts">
        <Button
          size="sm"
          icon="minus"
          data-testid="rest-subtract"
          aria-label={`Take ${ADJUST_SECONDS} seconds off the rest`}
          onClick={() => change({ addedSeconds: addedSeconds - ADJUST_SECONDS })}
        >
          {ADJUST_SECONDS}s
        </Button>
        <Button
          size="sm"
          icon="plus"
          data-testid="rest-add"
          aria-label={`Add ${ADJUST_SECONDS} seconds to the rest`}
          onClick={() => change({ addedSeconds: addedSeconds + ADJUST_SECONDS })}
        >
          {ADJUST_SECONDS}s
        </Button>
        <Button
          size="sm"
          icon="reset"
          data-testid="rest-restart"
          // An instant, not a reset counter: a restart is as immune to a
          // suspended tab as the original completion was.
          onClick={() => change({ startedAtMs: Date.now(), skipped: false })}
        >
          Restart
        </Button>
        <Button
          size="sm"
          variant="primary"
          className="skip"
          data-testid="rest-skip"
          onClick={() => change({ skipped: true })}
        >
          Skip
        </Button>
      </div>
    </div>
  );
}
