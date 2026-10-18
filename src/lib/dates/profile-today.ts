import { isValidTimeZone } from "@/lib/profile/timezone";
import { todayLocalDate } from "@/lib/dates/local-date";

/**
 * Today in the zone the server decides days in.
 *
 * The profile's zone is the truth for "what day is it": the snapshot's plan, the
 * planner and the cycle's dates are all measured in it, and the server carries
 * it in the snapshot (`preferences.timezone`) so the device can ask the same
 * question offline. The device's own zone only answers when no zone is known or
 * the one named is something this runtime cannot format. Reading the device
 * clock instead disagrees with the server for the hours a phone and a profile
 * sit on different sides of midnight — a trip, or a zone changed in Settings.
 *
 * Browser-safe and pure in `now`, so the midnight boundary is testable without
 * waiting for it.
 */
export function profileToday(
  zone: string | null | undefined,
  now: Date = new Date(),
): string {
  if (zone === null || zone === undefined || !isValidTimeZone(zone)) {
    return todayLocalDate(now);
  }

  // `en-CA` is the locale that writes a date as YYYY-MM-DD, the same trick the
  // server uses (`server/time/zone.ts`), so the two cannot format differently.
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

/**
 * The day a cached plan is for when it is not today, or null when it is today
 * or when nothing can be said.
 *
 * Nothing can be said without a usable zone: a copy cached before the zone was
 * carried reads as "cannot tell", exactly as the readiness check treats it, and
 * calling it stale would put a warning on a plan that may be perfectly current.
 */
export function stalePlanDate(
  planDate: string,
  zone: string | null | undefined,
  now: Date = new Date(),
): string | null {
  if (zone === null || zone === undefined || !isValidTimeZone(zone)) return null;
  return planDate === profileToday(zone, now) ? null : planDate;
}
