"use client";

import { useEffect, useState } from "react";

import { msUntilNextLocalMidnight } from "@/lib/offline/workout-readiness";
import { isValidTimeZone } from "@/lib/profile/timezone";

/**
 * The current instant, refreshed whenever the profile's day may have changed.
 *
 * A screen left open across midnight, or a phone brought back to the
 * foreground the next morning, would otherwise keep judging "is this plan for
 * today" by the clock it first rendered with. The timer fires just after the
 * next midnight in the profile's zone (a DST shift moves that boundary, so it
 * is recomputed from the clock each time it fires), and a return to the
 * foreground re-reads at once because a backgrounded page's timers are not
 * promised to run on time.
 *
 * Without a usable zone there is no day to cross, so nothing is scheduled. A
 * zone that becomes known after the first render (the snapshot arrives late)
 * re-reads the clock at once, since the instant held so far was taken without it.
 *
 * `everyMs` adds a steady tick for a screen that prints an elapsed time, such as
 * how long a workout has been open, which midnight alone would leave frozen.
 */
export function useProfileNow(
  zone: string | null | undefined,
  options: { everyMs?: number } = {},
): Date {
  const [now, setNow] = useState(() => new Date());
  const everyMs = options.everyMs ?? null;

  useEffect(() => {
    if (everyMs === null) return;

    const ticker = setInterval(() => setNow(new Date()), everyMs);
    return () => clearInterval(ticker);
  }, [everyMs]);

  useEffect(() => {
    if (zone === null || zone === undefined || !isValidTimeZone(zone)) return;

    // Not in the effect body itself: the render that followed the zone
    // arriving has already happened, and this is the read that corrects it.
    const reread = setTimeout(() => setNow(new Date()), 0);

    let timer: ReturnType<typeof setTimeout> | null = null;

    const arm = (): void => {
      const delay = msUntilNextLocalMidnight(zone, new Date()) + 1000;
      timer = setTimeout(() => {
        setNow(new Date());
        arm();
      }, delay);
    };
    arm();

    const onVisible = (): void => {
      if (document.visibilityState === "visible") setNow(new Date());
    };
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      clearTimeout(reread);
      if (timer !== null) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [zone]);

  return now;
}
