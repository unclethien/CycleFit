/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/components/RestTimer.jsx), licensed AGPL-3.0-or-later; see
 * NOTICE.md. Adapted: the fixed `#timer` bar is openGym's; the tick and the
 * catch-up listeners are CycleFit's own (PWA.md §3).
 */
"use client";

import { useEffect, useState } from "react";

import { RestTimerContent, useRestTimer } from "@/features/workouts/rest-timer";
import type {
  SnapshotActiveSessionPayload,
  SnapshotTodayPlanPayload,
} from "@/lib/workouts/snapshot";

/**
 * The one floating bar of the logger — fixed above the tab bar, where openGym
 * keeps it — carrying the rest between sets.
 *
 * The bar draws nothing at all when no rest is live. An empty bordered box
 * pinned above the tab bar is worse than no bar, which is why the decision
 * lives here and `useRestTimer` answers `showing` rather than the rest
 * component simply returning null inside a container that was already drawn.
 * The work timer for a held set is a centre sheet (`work-timer.tsx`) and not a
 * second mode of this bar: a person performing a set is looking at one clock,
 * and it should be the big one.
 *
 * The tick lives here and nowhere else. `useActiveSession` re-runs
 * `resolveActiveSession` on every render and hands back fresh object
 * identities, and every `SetRow` re-derives its prefill and filters the
 * operation list as it goes — so a one-second tick held at screen level would
 * re-render every row of the workout every second, on a phone, mid-set. This
 * component is a sibling of the exercise list rather than its parent, so its
 * own second-by-second redraws cost nothing else on the screen.
 *
 * Nothing here counts down. Every redraw asks the pure modules what the clock
 * says, so a tick that iOS never delivered costs a redraw and not a second
 * (PWA.md §3). The listeners below are what make the redraw happen promptly on
 * return; they are not what makes the answer right.
 */

export function TimerBar({
  session,
  plan,
  defaultRestSeconds,
}: {
  session: SnapshotActiveSessionPayload;
  plan: SnapshotTodayPlanPayload | null;
  defaultRestSeconds: number;
}) {
  const [now, setNow] = useState(() => Date.now());

  const rest = useRestTimer({ session, plan, defaultRestSeconds, now });
  const showing = rest.showing;

  /**
   * Redraw for as long as the bar is on screen — which outlasts the rest.
   *
   * Stopping at zero was the obvious thing and it was wrong: `now` would freeze
   * at the tick that crossed over, so the overrun would sit at `+0:00` and the
   * bar would never reach the staleness that dismisses it. The user would be
   * left looking at a spent timer that had stopped telling them anything, on a
   * screen Wake Lock is holding awake for them.
   *
   * A rest terminates this on its own: the overrun drives `isStale`, staleness
   * clears `showing`, and a cleared `showing` clears the interval — so it runs
   * for at most twice the rest it was serving.
   *
   * The dependency is a boolean rather than the clock, so the interval is made
   * once when the bar appears rather than torn down and rebuilt every second.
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

  /**
   * The bar floats over the page above the tab bar (openGym's `#timer`), so
   * while it is up the page gets extra bottom padding to scroll clear of it.
   */
  useEffect(() => {
    document.body.classList.toggle("resting", showing);
    return () => document.body.classList.remove("resting");
  }, [showing]);

  if (!showing || rest.state === null) return null;

  return (
    <section
      id="timer"
      className="rest"
      aria-label="Rest timer"
      data-testid="timer-bar"
    >
      <RestTimerContent
        state={rest.state}
        change={rest.change}
        addedSeconds={rest.addedSeconds}
      />
    </section>
  );
}
