import "server-only";

import { env } from "@/server/env";

/**
 * Reading a calendar day out of an instant, in the zone that owns it.
 *
 * Two callers need these same rules and must not answer them differently: the
 * offline snapshot decides which day "today" is, and `/stats` decides which
 * local days a window covers. A second copy of `resolveTimeZone` would be a
 * second fallback policy, and the first thing to drift would be which day a
 * user is shown.
 */

/**
 * Picks a zone that `Intl` will actually accept.
 *
 * `user_profiles.timezone` is plain unconstrained text and
 * `DEFAULT_TIMEZONE` is validated only as non-empty, so either can hold a
 * string that is not a real IANA zone — and `Intl.DateTimeFormat` throws
 * `RangeError` on one rather than degrading. Unguarded, one bad row turns the
 * caller into a 500 — and the first caller is the snapshot, which is the entire
 * offline cache: the user would be left unable to load a workout at all, on the
 * one screen that is supposed to work with no network.
 *
 * Falling back changes which calendar day the user is shown, which is wrong but
 * recoverable; failing the request is not. Both fallbacks are logged, because a
 * silently wrong day is its own bug report.
 */
export function resolveTimeZone(profileTimeZone: string | undefined): string {
  if (profileTimeZone !== undefined && isUsableTimeZone(profileTimeZone)) {
    return profileTimeZone;
  }

  if (profileTimeZone !== undefined) {
    console.warn(
      `Profile timezone "${profileTimeZone}" is not a zone Intl recognises; ` +
        "falling back to the configured default.",
    );
  }

  if (isUsableTimeZone(env.DEFAULT_TIMEZONE)) return env.DEFAULT_TIMEZONE;

  console.warn(
    `DEFAULT_TIMEZONE "${env.DEFAULT_TIMEZONE}" is not a zone Intl recognises; ` +
      "falling back to UTC.",
  );

  // Always accepted, so this cannot itself throw.
  return "UTC";
}

export function isUsableTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone });
    return true;
  } catch {
    return false;
  }
}

/**
 * The calendar date in a given zone.
 *
 * `en-CA` formats as `YYYY-MM-DD`, which is the same shape as the `date`
 * columns. Doing this with UTC arithmetic instead would put a user in Chicago
 * on tomorrow's workout from six in the evening. The zone has already been
 * checked by `resolveTimeZone`, so this cannot throw.
 */
export function localDate(instant: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(instant);
}
