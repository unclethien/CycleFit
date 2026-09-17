import {
  checkinDoneKey,
  checkinSkippedKey,
} from "@/features/today/checkin-local-state";

/**
 * The device flags the check-in card reads, for suites that are not about the
 * card.
 *
 * With a fresh jsdom `localStorage` neither flag is set, so `CheckinSection`
 * renders the recommendation rather than the row — which is correct, and would
 * otherwise force every test about the workout card, the offline badge or the
 * sync status to be rewritten around a presentation it was not written to
 * check. Seeding says "this user already checked in today on this device", the
 * state those tests were written in.
 *
 * The key format is imported rather than repeated: one definition of it lives
 * in the feature module, so a change there breaks compilation here instead of
 * silently seeding a key nothing reads.
 */

/** Records a check-in queued on this device for `date`, under `userId`. */
export function seedCheckinDone(userId: string, date: string): void {
  window.localStorage.setItem(checkinDoneKey(userId), date);
}

/** Records a "Not today" for `date`, under `userId`. */
export function seedCheckinSkipped(userId: string, date: string): void {
  window.localStorage.setItem(checkinSkippedKey(userId), date);
}

/** Back to a device that knows nothing about today, where the card shows. */
export function clearCheckinFlags(userId: string): void {
  window.localStorage.removeItem(checkinDoneKey(userId));
  window.localStorage.removeItem(checkinSkippedKey(userId));
}
