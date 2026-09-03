/**
 * Today in the user's own zone. A UTC read is yesterday for anyone training in
 * the evening west of Greenwich, and both `daily_checkins` and
 * `bodyweight_entries` are keyed on the calendar date rather than an instant.
 *
 * Browser-bundled: the device's clock and offset are the only answer available
 * offline, which is where this is read.
 */
export function todayLocalDate(now: Date = new Date()): string {
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 10);
}
