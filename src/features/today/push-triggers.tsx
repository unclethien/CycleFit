"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { activeAccount, StaleAccountError } from "@/lib/auth/active-account";
import {
  anyTopicRemembered,
  checkTodayTriggers,
  fetchNotificationPreferences,
  looksLikeIos,
  pushSupported,
  runningStandalone,
  subscribeThisBrowser,
  topicMirrorKnown,
} from "@/lib/push/client";

export type TodayPush = {
  /** Set when this phone should be asked to turn notifications on; null otherwise. */
  prompt: { failed: boolean } | null;
  /** Asks for the permission and subscribes this browser. Run from a tap. */
  enable: () => void;
};

/**
 * Today asking the server whether a notification is due (docs/PWA.md "Web Push"),
 * and the one place Today offers to turn notifications on.
 *
 * `cycle_ending` and `workout_reminder` are states rather than events. A host
 * scheduler notices a due workout reminder when one is installed; nothing
 * watches for an ending cycle, and a deployment without the scheduler has
 * nothing watching at all. `/today` is the screen someone opens, so it is the
 * screen that asks — and `POST /api/push/today` re-reads
 * consent, the clock and the deduplication key, so this hook is a nudge
 * with no authority of its own.
 *
 * It fires only when this browser's mirror of the account's notification
 * preferences has a topic on, which is the one thing it can know locally
 * without a request. A browser with no mirror for this account yet reads the
 * preferences once first, which writes the mirror — so someone who enabled
 * push before the mirror was kept per account keeps their notifications, and
 * the workout screen's rest-end one, without having to reopen Settings. After
 * that, a user who never enabled push pays nothing for it, and the check costs
 * one request per Today mount for everyone else.
 *
 * The prompt is for the person whose account has a reminder on but whose phone
 * has not agreed to show it — they turned it on somewhere else, or this browser
 * forgot. Someone who never turned a reminder on is never asked here; that is
 * Settings' to offer. The permission is asked for on the tap and never on
 * mount: Chrome penalises a prompt with no gesture behind it and iOS refuses
 * one outright.
 */
export function useTodayPush(): TodayPush {
  const asked = useRef(false);
  const [failed, setFailed] = useState(false);
  const eligible = useSyncExternalStore(subscribe, promptEligible, serverEligible);

  useEffect(() => {
    // Once per mount, not once per render: React runs effects twice in
    // development, and the second run would be a second request for the same
    // open. The server deduplicates anyway; this keeps the noise down.
    if (asked.current) return;
    asked.current = true;

    const mirrored = topicMirrorKnown()
      ? Promise.resolve()
      : fetchNotificationPreferences().then(() => undefined);

    void mirrored
      .then(() => {
        // Reading the preferences wrote the mirror the prompt is decided by.
        notify();
        return anyTopicRemembered() ? checkTodayTriggers() : undefined;
      })
      .catch(() => {
        // Offline, signed out, or push switched off since this browser last
        // saved: none of them is worth telling the user about on the screen
        // they opened to see today's workout.
      });
  }, []);

  async function enable(): Promise<void> {
    const account = activeAccount();
    try {
      if ((await subscribeThisBrowser(account)) === "refused") {
        // Refused, or put away: `denied` ends the prompt, `default` keeps it.
        setFailed(false);
        notify();
        return;
      }
      setFailed(false);
    } catch (error) {
      // The screen is going away with the account it was acting for.
      if (error instanceof StaleAccountError) return;
      setFailed(true);
    }
    notify();
  }

  return {
    prompt: eligible || failed ? { failed } : null,
    enable: () => void enable(),
  };
}

const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function notify(): void {
  for (const listener of listeners) listener();
}

/**
 * Whether this phone should be asked: it can show notifications at all, has not
 * answered the permission, and the account has a reminder on that needs it.
 * iOS shows push only to a Home-Screen app, so a Safari tab is never asked.
 */
function promptEligible(): boolean {
  if (!pushSupported()) return false;
  if (looksLikeIos() && !runningStandalone()) return false;
  return Notification.permission === "default" && anyTopicRemembered();
}

/** The server cannot read the permission or the mirror, so it asks nothing. */
function serverEligible(): boolean {
  return false;
}
