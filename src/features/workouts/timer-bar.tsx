"use client";

import { useEffect, useState } from "react";

import { RestTimerContent, useRestTimer } from "@/features/workouts/rest-timer";
import type {
  SnapshotActiveSessionPayload,
  SnapshotTodayPlanPayload,
} from "@/lib/workouts/snapshot";

/**
 * The rest between sets, docked on top of the tab bar while one is owed.
 *
 * Nothing is drawn when no rest is live: `useRestTimer` answers `showing` so
 * the dock is never an empty strip. A held set's clock is the centre sheet in
 * `work-timer.tsx`, not a second mode of this bar — someone performing a set
 * watches one clock, and it should be the big one.
 *
 * The one-second tick lives here, in a sibling of the exercise list, so a
 * redraw of the clock re-renders nothing else on the screen. And nothing here
 * counts down: every redraw asks the pure modules what the clock says, so a
 * tick iOS never delivered costs a redraw and not a second (PWA.md §3).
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

  /*
   * Tick for as long as the dock is up, which outlasts the rest itself: the
   * overrun is what eventually makes the rest stale and takes the dock down,
   * and a clock frozen at the zero crossing would never get there. Keyed on
   * the boolean so the interval is made once, not rebuilt every second.
   */
  useEffect(() => {
    if (!showing) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [showing]);

  /*
   * Redraw the moment the page is looked at again. iOS throttles or suspends
   * a backgrounded page's interval, and any one of these three events is
   * enough to catch up, so all three are listened for.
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

  // While the dock is up the page pads its bottom so the last set can scroll clear of it.
  useEffect(() => {
    document.body.classList.toggle("resting", showing);
    return () => document.body.classList.remove("resting");
  }, [showing]);

  if (!showing || rest.state === null) return null;

  return (
    <section
      id="timer"
      className="nx-restbar"
      aria-label="Rest timer"
      data-testid="timer-bar"
    >
      <RestTimerContent
        key={rest.restKey}
        state={rest.state}
        change={rest.change}
        addedSeconds={rest.addedSeconds}
      />
    </section>
  );
}
