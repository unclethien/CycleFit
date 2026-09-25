"use client";

import { useEffect, useRef } from "react";

import {
  anyTopicRemembered,
  checkTodayTriggers,
  fetchNotificationPreferences,
  topicMirrorKnown,
} from "@/lib/push/client";

/**
 * Today asking the server whether a notification is due (docs/PWA.md "Web Push").
 *
 * `cycle_ending` and `workout_reminder` are states rather than events, and this
 * deployment has no scheduler to notice a state. `/today` is the screen someone
 * opens, so it is the screen that asks — and `POST /api/push/today` re-reads
 * consent, the clock and the deduplication key, so this component is a nudge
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
 * Renders nothing.
 */
export function TodayPushTriggers() {
  const asked = useRef(false);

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
      .then(() => (anyTopicRemembered() ? checkTodayTriggers() : undefined))
      .catch(() => {
        // Offline, signed out, or push switched off since this browser last
        // saved: none of them is worth telling the user about on the screen
        // they opened to see today's workout.
      });
  }, []);

  return null;
}
