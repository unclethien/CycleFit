"use client";

import { useEffect, useState } from "react";

import { Button } from "@/components/nx";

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
 * The rest between sets: whether one is owed (`useRestTimer`) and how the dock
 * shows it (`RestTimerContent`).
 *
 * Split so `TimerBar` can know whether a rest is showing before it draws a
 * dock at all. The clock is not held here: `now` arrives from `TimerBar`,
 * which owns the single tick, and every redraw asks `rest-timer.ts` what the
 * time is rather than counting (PWA.md §3).
 */

const ADJUST_SECONDS = 15;

/**
 * The user's changes to the rest being taken now.
 *
 * Keyed on the set and the instant it was completed. The id alone is not
 * enough: the same set can be completed twice across a partial drain
 * (OFFLINE_SYNC.md §6), and a skip left from the first would swallow the
 * second rest. The instant alone is not enough either, since two sets can
 * complete in the same millisecond. Epoch milliseconds, because the instant
 * arrives as device text before a drain and as server text after.
 *
 * Held in component state only. If iOS discards the page, a restart falls back
 * to the original completion and a skip comes back: the timer under-reports
 * rather than over-reports, and one tap fixes it.
 */
type RestOverride = {
  key: string;
  addedSeconds: number;
  startedAtMs: number | null;
  skipped: boolean;
};

const overrideKey = (anchor: RestAnchor): string =>
  `${anchor.setId}:${anchor.completedAtMs}`;

/** What `TimerBar` needs to decide whether to draw the dock, and what to put in it. */
export type RestTimerView = {
  showing: boolean;
  state: RestState | null;
  /** The adjustment in force, so ±15 s moves from it rather than from zero. */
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

  // Compared during render, not cleared in an effect, so the next set's rest
  // never spends a frame suppressed by the previous set's skip.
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

  // The instant the rest is due, from the same timestamps the dock draws, so
  // the notification and the clock can never disagree.
  const deadlineMs =
    anchor === null || state === null || !showing
      ? null
      : (applied?.startedAtMs ?? anchor.completedAtMs) + state.totalSeconds * 1000;

  /*
   * Hands the deadline to the service worker so a locked phone still hears
   * that the rest is over (docs/PWA.md "Web Push"). The preference is read
   * from this device's mirror, because the logger answers with no network;
   * the worker stays quiet if a window is visible at the deadline.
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
 * The rest as the dock shows it: the clock and what it is out of, a bar that
 * drains in the ramp colour, then the four controls on their own line so they
 * never fight the clock for a phone's width.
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
  const left = state.isOver
    ? 0
    : Math.max(0, Math.min(100, (state.remainingSeconds / state.totalSeconds) * 100));

  return (
    <div className="nx-restbar-in" data-testid="rest-timer">
      <div className="nx-restbar-head">
        <b className="nx-restbar-clock tabular-nums" data-testid="rest-remaining">
          {state.isOver
            ? `+${formatRest(state.overrunSeconds)}`
            : formatRest(state.remainingSeconds)}
        </b>
        {/*
          Announced, while the clock is not: the label changes when the rest
          starts and when it ends, the two moments worth interrupting for. A
          live clock would be read out every second for the length of the rest.
        */}
        <span className="nx-restbar-label" aria-live="polite">
          {state.isOver ? "Rest over" : "Rest"}
        </span>
        <span className="nx-restbar-of tabular-nums" aria-hidden="true">
          {state.isOver ? "past" : "of"} {formatRest(state.totalSeconds)}
        </span>
      </div>
      <div className="nx-restbar-track" data-over={state.isOver ? "true" : "false"}>
        <i style={{ transform: `scaleX(${left / 100})` }} />
      </div>

      <div className="nx-restbar-acts">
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
          // An instant, not a counter reset: as immune to a suspended tab as
          // the completion it replaces.
          onClick={() => change({ startedAtMs: Date.now(), skipped: false })}
        >
          Restart
        </Button>
        <Button
          size="sm"
          className="nx-restbar-skip"
          data-testid="rest-skip"
          onClick={() => change({ skipped: true })}
        >
          Skip
        </Button>
      </div>
    </div>
  );
}
