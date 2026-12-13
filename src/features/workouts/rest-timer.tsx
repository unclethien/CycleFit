"use client";

import { useEffect, useRef, useState } from "react";

import { Icon } from "@/components/icon";
import { Button } from "@/components/nx";

import {
  cancelRestNotification,
  scheduleRestNotification,
  topicRemembered,
} from "@/lib/push/client";
import { playRestCue } from "@/lib/workouts/rest-cue";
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
 * How far past due a rest may be and still be announced. The cue says "now"; a
 * page that was suspended and found the rest long over has nothing to announce,
 * and a reload mid-workout must not beep at a rest that ended minutes ago.
 */
const CUE_WINDOW_SECONDS = 3;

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
  /** Names the rest on screen, so the dock can start afresh for the next one. */
  restKey: string | null;
  /** The exercise whose set the rest is measured from. */
  restLogId: string | null;
  /** When that set was ticked, so a newer tick can be told from a fallback. */
  restFromMs: number | null;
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
   *
   * With no deadline (the set was unticked, the rest skipped or long over) the
   * announcement is withdrawn, so a locked phone is not told a rest is over for
   * a set that is no longer done. The worker keeps its timer across page loads,
   * so this is said on every mount without a rest, not only on a change.
   */
  useEffect(() => {
    if (deadlineMs === null) {
      cancelRestNotification();
      return;
    }
    if (!topicRemembered("rest_complete")) return;
    scheduleRestNotification(deadlineMs, "Rest is over");
  }, [deadlineMs]);

  /*
   * The cue, once per rest as it is being served: a restart or a ±15 s change
   * makes a new rest end, so it is keyed on what the end depends on and not on
   * the set alone.
   */
  const cueKey =
    anchor === null || state === null
      ? null
      : `${overrideKey(anchor)}:${String(applied?.startedAtMs ?? 0)}:${String(state.totalSeconds)}`;
  const due = showing && state !== null && state.isOver;
  const withinWindow = state !== null && state.overrunSeconds <= CUE_WINDOW_SECONDS;
  const cued = useRef<string | null>(null);
  useEffect(() => {
    if (!due || cueKey === null || cued.current === cueKey) return;
    cued.current = cueKey;
    if (withinWindow) playRestCue();
  }, [due, cueKey, withinWindow]);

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

  return {
    showing,
    restKey: anchor === null ? null : overrideKey(anchor),
    restLogId: anchor?.exerciseLogId ?? null,
    restFromMs: anchor?.completedAtMs ?? null,
    state,
    addedSeconds: applied?.addedSeconds ?? 0,
    change,
  };
}

/**
 * The rest as the dock shows it: the clock and a bar that drains in the ramp
 * colour, and nothing else until it is tapped. The four actions are for the
 * few seconds someone wants to change the rest, not for the minutes they are
 * only waiting, so they open on their own line and never fight the clock for a
 * phone's width.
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
  // Per rest: `TimerBar` keys this by the rest, so the next one always opens
  // collapsed, including one that takes over while the dock is still up.
  const [open, setOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);

  const left = state.isOver
    ? 0
    : Math.max(0, Math.min(100, (state.remainingSeconds / state.totalSeconds) * 100));

  return (
    <div className="nx-restbar-in" data-testid="rest-timer">
      {/*
        Announced, while the clock is not: the words change when the rest
        starts and when it ends, the two moments worth interrupting for. A live
        clock would be read out every second for the length of the rest.
      */}
      <span className="sr-only" aria-live="polite">
        {state.isOver ? "Rest over" : "Resting"}
      </span>
      <button
        ref={toggle}
        type="button"
        className="nx-restbar-main"
        aria-expanded={open}
        aria-controls={open ? "rest-actions" : undefined}
        data-testid="rest-toggle"
        onClick={() => setOpen(!open)}
      >
        <span className="nx-restbar-head">
          <b className="nx-restbar-clock tabular-nums" data-testid="rest-remaining">
            {state.isOver
              ? `+${formatRest(state.overrunSeconds)}`
              : formatRest(state.remainingSeconds)}
          </b>
          <span className="sr-only">Change the rest</span>
          <Icon name={open ? "chevronDown" : "chevronUp"} />
        </span>
        <span
          className="nx-restbar-track"
          data-over={state.isOver ? "true" : "false"}
          data-testid="rest-track"
        >
          <i style={{ transform: `scaleX(${left / 100})` }} />
        </span>
      </button>

      {open ? (
        <div className="nx-restbar-acts" id="rest-actions">
          {/* The sign is the word: "−15 s" says what the tap does, and the
              name starts with it so a spoken "−15" finds the button. */}
          <Button
            size="sm"
            data-testid="rest-subtract"
            aria-label={`−${ADJUST_SECONDS} seconds rest`}
            onClick={() => change({ addedSeconds: addedSeconds - ADJUST_SECONDS })}
          >
            {`−${ADJUST_SECONDS} s`}
          </Button>
          <Button
            size="sm"
            data-testid="rest-add"
            aria-label={`+${ADJUST_SECONDS} seconds rest`}
            onClick={() => change({ addedSeconds: addedSeconds + ADJUST_SECONDS })}
          >
            {`+${ADJUST_SECONDS} s`}
          </Button>
          <Button
            size="sm"
            icon="reset"
            data-testid="rest-restart"
            // An instant, not a counter reset: as immune to a suspended tab as
            // the completion it replaces.
            onClick={() => {
              change({ startedAtMs: Date.now(), skipped: false });
              // Done with the actions: close them, and keep focus on the bar
              // rather than on a button that has just left the page.
              setOpen(false);
              toggle.current?.focus();
            }}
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
      ) : null}
    </div>
  );
}
