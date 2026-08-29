"use client";

import { useEffect, useState } from "react";

import {
  formatRest,
  restAnchorFor,
  restStateAt,
  type RestAnchor,
} from "@/lib/workouts/rest-timer";
import type {
  SnapshotActiveSessionPayload,
  SnapshotTodayPlanPayload,
} from "@/lib/workouts/snapshot";

/**
 * The rest between sets.
 *
 * A leaf on purpose. `useActiveSession` re-runs `resolveActiveSession` on every
 * render and hands back fresh object identities, and every `SetRow` re-derives
 * its prefill and filters the operation list as it goes — so a one-second tick
 * held at screen level would re-render every row of the workout every second,
 * on a phone, mid-set. The tick is state here and nowhere else; what the parent
 * passes down changes only when a set is actually completed.
 *
 * Nothing here counts down. Every redraw asks `rest-timer.ts` what the clock
 * says, so a tick that iOS never delivered costs a redraw and not a second
 * (PWA.md §3). The listeners below are what make the redraw happen promptly on
 * return; they are not what makes the answer right.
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

export function RestTimer({
  session,
  plan,
  defaultRestSeconds,
}: {
  session: SnapshotActiveSessionPayload;
  plan: SnapshotTodayPlanPayload | null;
  defaultRestSeconds: number;
}) {
  const [now, setNow] = useState(() => Date.now());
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
   * Redraw for as long as the bar is on screen — which outlasts the rest.
   *
   * Stopping at zero was the obvious thing and it was wrong: `now` would freeze
   * at the tick that crossed over, so the overrun would sit at `+0:00` and the
   * bar would never reach the staleness that dismisses it. The user would be
   * left looking at a spent timer that had stopped telling them anything, on a
   * screen Wake Lock is holding awake for them.
   *
   * This terminates on its own. The overrun is what drives `isStale`, staleness
   * clears `showing`, and a cleared `showing` clears the interval — so it runs
   * for at most twice the rest it was serving.
   *
   * The dependency is a boolean rather than the clock, so the interval is made
   * once when a rest starts rather than torn down and rebuilt every second.
   */
  useEffect(() => {
    if (!showing) return;

    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [showing]);

  /**
   * Catch up the moment the page is looked at again.
   *
   * A backgrounded page gets its interval throttled or suspended outright on
   * iOS, so without these the first correct redraw after a screen lock would
   * wait for a tick that is not coming. The answer was never wrong — it simply
   * was not drawn — and any one of the three events is enough, which is why all
   * three are registered rather than the one that ought to be sufficient. The
   * sync engine hedges the same way for the same reason.
   */
  useEffect(() => {
    const resync = (): void => setNow(Date.now());

    document.addEventListener("visibilitychange", resync);
    window.addEventListener("pageshow", resync);
    window.addEventListener("focus", resync);

    return () => {
      document.removeEventListener("visibilitychange", resync);
      window.removeEventListener("pageshow", resync);
      window.removeEventListener("focus", resync);
    };
  }, []);

  if (anchor === null || state === null || !showing) return null;

  const key = overrideKey(anchor);
  const change = (patch: Partial<Omit<RestOverride, "key">>): void =>
    setOverride({
      key,
      addedSeconds: applied?.addedSeconds ?? 0,
      startedAtMs: applied?.startedAtMs ?? null,
      skipped: applied?.skipped ?? false,
      ...patch,
    });

  return (
    <section
      // Sticky rather than in the flow: the rest is the one thing on this screen
      // that is worth reading without first finding it.
      className="sticky top-0 z-10 flex flex-col gap-2 rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-4 py-3"
      data-testid="rest-timer"
    >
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
          onClick={() =>
            change({ addedSeconds: (applied?.addedSeconds ?? 0) - ADJUST_SECONDS })
          }
        >
          −{ADJUST_SECONDS}s
        </button>
        <button
          type="button"
          data-testid="rest-add"
          className="min-h-11 flex-1 rounded-lg border border-[var(--color-border-subtle)] text-sm"
          onClick={() =>
            change({ addedSeconds: (applied?.addedSeconds ?? 0) + ADJUST_SECONDS })
          }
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
    </section>
  );
}
