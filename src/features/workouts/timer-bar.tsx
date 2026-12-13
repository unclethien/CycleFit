"use client";

import { useEffect, useRef, useState } from "react";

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
/** A phone held sideways: the screen too short for the dock and two set rows. */
const SHORT_SCREEN = "(max-height: 480px)";

/** Room left between the line brought forward and the dock's top edge. */
const CLEARANCE = 8;

/**
 * The next set of the exercise just ticked, brought clear of the dock when its
 * rest starts on a short screen. Upright there is room for the set just
 * ticked, its question and the next set above the dock; sideways the question
 * alone pushes the next set under it.
 *
 * Only the next set's main line is brought up, against the dock as it is
 * drawn (a new rest opens it closed), not the whole open set against the room
 * kept for the dock's open actions: moving that far would take the set just
 * ticked, and the question under the lifter's finger, off the top.
 *
 * Never across cards: in a superset the open set is the partner's, and the
 * cue button is the way there. Never into a hidden card, and never while a
 * field has focus, where the page moving would move the caret's line too.
 * Smooth unless the phone asks for less motion.
 */
function bringNextSetClear(dock: HTMLElement, exerciseLogId: string): void {
  if (typeof window.matchMedia !== "function") return;
  if (!window.matchMedia(SHORT_SCREEN).matches) return;
  const focused = document.activeElement;
  if (focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement) {
    return;
  }
  const card = document.querySelector<HTMLElement>(
    `[data-testid="exercise-${CSS.escape(exerciseLogId)}"]`,
  );
  const open = card?.querySelector<HTMLElement>(
    '[data-testid^="set-row-"][data-open="true"]',
  );
  if (!open || open.closest("[hidden]") !== null) return;
  const line = open.querySelector<HTMLElement>(".nx-set-line") ?? open;
  // Where the dock is laid out, not where its rise into place has it drawn
  // this frame, which is up to 24px lower; it is fixed, so this is measured
  // from the top of the screen.
  const overlap = line.getBoundingClientRect().bottom - (dock.offsetTop - CLEARANCE);
  if (overlap <= 0) return;
  const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  window.scrollBy({ top: overlap, behavior: still ? "auto" : "smooth" });
}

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

  /*
   * The dock's height above the bottom safe area, published on the root while
   * it is up, so a toast can sit on its top edge (`world.css`, toast). Measured
   * rather than assumed: it is taller with the actions open and with larger
   * system text. Observed, so a change of either moves the toast with it; the
   * clock's tick changes no height and costs nothing here.
   */
  const dock = useRef<HTMLElement>(null);
  useEffect(() => {
    const element = dock.current;
    if (!showing || element === null) return;
    const root = document.documentElement.style;
    const publish = (): void => {
      const inset = parseFloat(getComputedStyle(element).paddingBottom) || 0;
      const height = Math.max(0, element.offsetHeight - inset);
      root.setProperty("--nx-restbar-height", `${height}px`);
    };
    publish();
    const observer =
      typeof ResizeObserver === "function" ? new ResizeObserver(publish) : null;
    observer?.observe(element);
    return () => {
      observer?.disconnect();
      root.removeProperty("--nx-restbar-height");
    };
  }, [showing]);

  /*
   * Once per rest, and only for a rest a tick has just started: the latest
   * tick this screen has seen is remembered from the first render, so opening
   * or reloading the logger mid-rest moves nothing, and neither does an untick
   * that hands the rest back to an earlier set.
   */
  const { restFromMs, restLogId } = rest;
  const latestTick = useRef(restFromMs);
  useEffect(() => {
    if (restFromMs === null) return;
    const seen = latestTick.current;
    if (seen !== null && restFromMs <= seen) return;
    latestTick.current = restFromMs;
    if (showing && restLogId !== null && dock.current !== null) {
      bringNextSetClear(dock.current, restLogId);
    }
  }, [restFromMs, restLogId, showing]);

  if (!showing || rest.state === null) return null;

  return (
    <section
      ref={dock}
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
