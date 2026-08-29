"use client";

import { useEffect, useSyncExternalStore } from "react";

/**
 * Holds the screen awake during a workout, and never insists (PWA.md §3).
 *
 * Wake Lock is a convenience and not the mechanism that makes the rest timer
 * correct — `rest-timer.ts` recomputes from absolute instants precisely so that
 * a screen lock cannot make it wrong. That distinction is what licenses every
 * failure here to be swallowed: a lock that is refused, unsupported, or dropped
 * costs the user a screen that dims, never a set that goes unrecorded
 * (`PRODUCT_SPEC` §13, "failure never blocks logging").
 *
 * Refusals are ordinary rather than exceptional. Safari only gained Wake Lock
 * in 16.4, it did not work in an installed standalone PWA until iOS 18.4 — the
 * exact configuration this app is built for — and Low Power Mode rejects it
 * outright. All three are the normal case for somebody's phone, so none of them
 * is reported.
 *
 * The lock is requested on transitions only: when the setting changes, and when
 * the page becomes visible. The browser silently releases a lock whenever the
 * page hides, so re-acquiring on return is what keeps it held across a glance
 * at a message — and doing it on transitions rather than on render keeps a
 * rejecting API from being asked again every second the timer redraws.
 */
export type WakeLockResult = {
  /** Whether this browser has the API at all; the toggle hides when it does not. */
  supported: boolean;
};

/**
 * Whether the API exists, read the way the rest of the app reads browser state.
 *
 * `useSyncExternalStore` rather than an effect writing to `useState`, matching
 * `install-guidance.tsx` and `sync-engine-provider.tsx`: the server has no
 * `navigator`, so the server snapshot is false and React owns the transition to
 * the client's real answer. Support does not change while the page is open, so
 * the subscription is a no-op.
 */
const subscribeToSupport = () => () => {};
const hasWakeLock = (): boolean =>
  typeof navigator !== "undefined" && "wakeLock" in navigator;
const noWakeLockOnServer = (): boolean => false;

export function useWakeLock(enabled: boolean): WakeLockResult {
  const supported = useSyncExternalStore(
    subscribeToSupport,
    hasWakeLock,
    noWakeLockOnServer,
  );

  useEffect(() => {
    if (typeof navigator === "undefined" || !("wakeLock" in navigator)) return;

    /**
     * Whether the lock is still wanted by the time an awaited request answers.
     *
     * A request in flight when the user toggles the setting off, or when the
     * screen unmounts, would otherwise resolve into a lock nobody holds a
     * reference to and nobody releases.
     */
    let wanted = enabled;
    let sentinel: WakeLockSentinel | null = null;

    const drop = (): void => {
      const held = sentinel;
      sentinel = null;
      // Releasing an already-released sentinel rejects, and a rejection nobody
      // handles is a crash in a handler that had nothing to do with logging.
      void held?.release().catch(() => {});
    };

    const acquire = async (): Promise<void> => {
      if (!wanted || sentinel !== null) return;
      if (typeof document !== "undefined" && document.hidden) return;

      try {
        const granted = await navigator.wakeLock.request("screen");

        /**
         * Both halves of this are about the world moving while the request was
         * in flight, and the guard at the top of this function cannot see either
         * because it ran before the `await`.
         *
         * `!wanted` — asked for, then turned off or unmounted before it landed.
         *
         * `sentinel !== null` — asked for twice. A back-forward-cache restore
         * fires `pageshow` AND `visibilitychange` in quick succession and both
         * reach here before either resolves, so the second grant would overwrite
         * the first and leave it held by nobody: the hook would then release
         * only the one it remembers, and the screen would stay awake after the
         * user had explicitly turned it off.
         */
        if (!wanted || sentinel !== null) {
          void granted.release().catch(() => {});
          return;
        }

        sentinel = granted;
        // The browser releases the lock on its own when the page hides; this is
        // how the hook learns, so that returning to the page re-acquires rather
        // than believing it still holds one.
        granted.addEventListener("release", () => {
          if (sentinel === granted) sentinel = null;
        });
      } catch {
        // Unsupported, refused, or in Low Power Mode. All cosmetic, and a
        // `try` rather than a `.catch` because the getter itself can throw
        // synchronously in an insecure context.
      }
    };

    const onVisible = (): void => {
      if (typeof document !== "undefined" && !document.hidden) void acquire();
    };

    void acquire();

    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("pageshow", onVisible);

    return () => {
      wanted = false;
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pageshow", onVisible);
      drop();
    };
  }, [enabled]);

  return { supported };
}
