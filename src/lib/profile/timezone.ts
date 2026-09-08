import { z } from "zod";

/**
 * The zone the user's calendar days are measured in.
 *
 * Not cosmetic: the snapshot, the planner, the rest-day rotation and the
 * coach's `context.today` all decide "what is today" from `user_profiles
 * .timezone`, so a wrong zone puts a user on the wrong day. Registration writes
 * `DEFAULT_TIMEZONE`; onboarding sends what the device reports, and Settings
 * lets the user correct it.
 *
 * Browser-safe (no `server-only`, no Drizzle): onboarding, the Settings form
 * and both Route Handlers validate with this one module.
 */

/**
 * Whether date math can actually be done with this id.
 *
 * Construction rather than membership of `Intl.supportedValuesOf("timeZone")`
 * on purpose: that list leaves out ids the same runtime will construct — a
 * legacy link like `US/Central`, or an alias like `Asia/Calcutta` on an older
 * ICU — and refusing the user's own device zone would be absurd. Anything that
 * fails here must never be stored: the planner would throw on it later, far
 * from the write that caused it.
 */
export function isValidTimeZone(id: string): boolean {
  if (id.trim() === "") return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: id });
    return true;
  } catch {
    return false;
  }
}

export const timezoneSchema = z
  .string()
  .trim()
  .max(120)
  .refine(isValidTimeZone, "That is not a time zone this device recognises.");

/**
 * The ids the Settings picker offers, with `current` prepended when the
 * canonical list does not carry it — an accepted alias must not read as a blank
 * row on the screen that edits it.
 */
export function listTimeZones(current?: string | null): string[] {
  const supported = Intl.supportedValuesOf("timeZone");
  if (current == null || current === "" || supported.includes(current)) {
    return [...supported];
  }
  return [current, ...supported];
}

/** What this device thinks its zone is, or null when it will not say. */
export function deviceTimeZone(): string | null {
  try {
    const { timeZone } = new Intl.DateTimeFormat().resolvedOptions();
    return timeZone && isValidTimeZone(timeZone) ? timeZone : null;
  } catch {
    return null;
  }
}
