import { variantHasField, type SetVariant } from "@/lib/workouts/modality";
import type { SetEntry } from "@/lib/workouts/set-entry";

/**
 * Whether a time is long enough past what the set asked for to be asked about
 * before it is saved.
 *
 * A work timer left running is the usual cause: the lifter finished the plank,
 * put the phone down and tapped "Stop and complete set" minutes later. Saved,
 * that time becomes the longest-hold record and the base the next target is
 * built on, and a finished workout cannot be changed. So the logger asks at
 * entry, the same way `load-plausibility.ts` asks about a slipped digit.
 *
 * - With a target, past twice it. A hold done for twice its target is far past
 *   any one workout's progress, and a forgotten timer is usually much further.
 * - With none, past three minutes, which is longer than almost any hold.
 *
 * Check the same duration field that enables the work timer.
 *
 * Browser-bundled: no `server-only`, no Drizzle.
 */

/** How many times the target a time may be before it is asked about. */
export const DURATION_JUMP_FACTOR = 2;

/** The time asked about when the set has no target to compare with. */
export const NO_TARGET_CEILING_SECONDS = 180;

/** What a long time was held to, so the question can name it. */
export type DurationComparison =
  { kind: "target"; targetSeconds: number } | { kind: "ceiling" };

/** A time to confirm, in seconds. */
export type DurationQuestion = {
  seconds: number;
  comparison: DurationComparison;
};

/**
 * The question to ask before saving this entry's time, or null to save it.
 *
 * Asks nothing for a variant it does not check, a blank or zero time, or a
 * time the caller says the lifter already confirmed or the set already holds.
 */
export function durationToConfirm(input: {
  entry: Pick<SetEntry, "duration">;
  variant: SetVariant;
  /** The set's displayed target time, in seconds, or null when it has none. */
  targetSeconds: number | null;
  /** A time already settled for this set: stored, or kept at an earlier ask. */
  settledSeconds?: readonly (number | null)[];
}): DurationQuestion | null {
  if (!variantHasField(input.variant, "duration")) return null;

  const seconds = input.entry.duration;
  if (seconds === null || seconds <= 0) return null;
  if (input.settledSeconds?.includes(seconds)) return null;

  const target = input.targetSeconds;
  if (target !== null && target > 0) {
    return seconds > target * DURATION_JUMP_FACTOR
      ? { seconds, comparison: { kind: "target", targetSeconds: target } }
      : null;
  }

  return seconds > NO_TARGET_CEILING_SECONDS
    ? { seconds, comparison: { kind: "ceiling" } }
    : null;
}
