"use client";

import { useCallback, useSyncExternalStore } from "react";

/**
 * Whether today's check-in has been answered, or waved off, on THIS device.
 *
 * The server can say what the day holds (`GET /api/checkins/[date]`), but only
 * the open editor asks it: Today renders from a precached shell with no network
 * in the basement case, and a read on every Today render to decide between a
 * card and a row is more machinery than the card is worth. So both facts live
 * in `localStorage` and are read through `useSyncExternalStore` — the
 * supported way to read browser-only state without a hydration mismatch or a
 * setState-in-effect cascade, and the same way the install hint reads its own
 * device-only flag.
 * Blocked storage degrades to showing the card, which is the harmless failure
 * for something the user can skip again in one tap.
 *
 * The consequence accepted with it: a check-in made on another device
 * re-prompts here. The sheet upserts on (user, date), so answering twice
 * changes nothing.
 *
 * The keys carry the signed-in user's id because `localStorage` is shared by
 * every account that signs in on one browser — unsuffixed, one person's "Not
 * today" would hide the card from the next. The offline queue this sits beside
 * is scoped the same way.
 *
 * A stored date rather than a boolean: the recommendation is per calendar day,
 * and a date compared against the day on screen expires itself at midnight with
 * nothing to clear.
 */

/** The day a check-in was last queued from this device, for this user. */
export function checkinDoneKey(userId: string): string {
  return `cyclefit:checkin-done:${userId}`;
}

/** The day this user last tapped "Not today". */
export function checkinSkippedKey(userId: string): string {
  return `cyclefit:checkin-skipped:${userId}`;
}

const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);

  // A second tab signed in as the same user can answer the check-in too.
  window.addEventListener("storage", listener);

  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

function notify(): void {
  for (const listener of listeners) listener();
}

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    // Private mode or blocked storage: nothing was remembered, so the card
    // comes back. Better than hiding a recommendation the user never saw.
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Nothing to do — the card simply reappears on the next render.
  }
  notify();
}

export type CheckinDay = {
  /** A check-in for this date was queued from this device. */
  done: boolean;
  /** This date's recommendation was dismissed. */
  skipped: boolean;
  markDone: () => void;
  skipToday: () => void;
};

/**
 * `userId` is `string | null`: while the queue owner is unknown this reads and
 * writes nothing and reports neither flag, which shows the card — the same
 * degraded behaviour blocked storage gets.
 */
export function useCheckinDay(userId: string | null, date: string): CheckinDay {
  const doneKey = userId === null ? null : checkinDoneKey(userId);
  const skippedKey = userId === null ? null : checkinSkippedKey(userId);

  const readDone = useCallback(
    () => (doneKey === null ? null : read(doneKey)),
    [doneKey],
  );
  const readSkipped = useCallback(
    () => (skippedKey === null ? null : read(skippedKey)),
    [skippedKey],
  );

  /**
   * `/today` is a static shell, rendered once and precached (PWA.md §2), so a
   * card in it would be markup built on one day and hydrated on another.
   * Reporting the day as already answered is what keeps it out until the
   * device's own storage has been read.
   */
  const answered = useCallback(() => date, [date]);

  const doneOn = useSyncExternalStore(subscribe, readDone, answered);
  const skippedOn = useSyncExternalStore(subscribe, readSkipped, answered);

  const markDone = useCallback(() => {
    if (doneKey !== null) write(doneKey, date);
  }, [doneKey, date]);

  const skipToday = useCallback(() => {
    if (skippedKey !== null) write(skippedKey, date);
  }, [skippedKey, date]);

  return { done: doneOn === date, skipped: skippedOn === date, markDone, skipToday };
}
