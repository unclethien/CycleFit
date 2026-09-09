"use client";

import { useEffect, useRef } from "react";

import { anyTopicRemembered, checkTodayTriggers } from "@/lib/push/client";

/**
 * Today asking the server whether a notification is due (docs/PWA.md "Web Push").
 *
 * `cycle_ending` and `workout_reminder` are states rather than events, and this
 * deployment has no scheduler to notice a state. `/today` is the screen someone
 * opens, so it is the screen that asks — and `POST /api/push/today` re-reads
 * consent, the clock and the deduplication key, so this component is a nudge
 * with no authority of its own.
 *
 * It fires only when this browser has already saved notification preferences,
 * which is the one thing it can know locally without a request. A user who
 * never enabled push therefore pays nothing for it, and the check costs one
 * request per Today mount for everyone else.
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

    if (!anyTopicRemembered()) return;

    void checkTodayTriggers().catch(() => {
      // Offline, signed out, or push switched off since this browser last
      // saved: none of them is worth telling the user about on the screen
      // they opened to see today's workout.
    });
  }, []);

  return null;
}
