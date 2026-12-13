/**
 * Which sets count toward volume, and what each one adds: the one rule every
 * figure the app calls volume applies (PRODUCT_SPEC §9).
 *
 * Volume is the sum of (load + added load) × reps over completed working sets
 * of FINISHED workouts. The Overview tile, the weekly body-region bars, the
 * trend and the post-workout summary all read it from here: the server reads
 * apply it in SQL through `VOLUME_WORKOUT_STATUSES` and the same arithmetic,
 * and the summary, which runs in the browser, calls `volumeOfSets`.
 *
 * Finished means the `completed` status, which is what finishing gives,
 * including a workout ended early with "End now" or "End at last set": the
 * lifter chose to finish it, and every set they logged is work they did. An
 * abandoned workout closes "without counting as finished", as its confirmation
 * says, so its sets are kept in History and count toward no volume figure. An
 * open workout's sets are still being logged, and a total that grows while it
 * is being read is not a figure.
 *
 * The external load only. Bodyweight is not folded in, because a pull-up at the
 * lifter's own mass would put a hundred kilograms of "volume" into a day that
 * added no load. Assistance is not subtracted either: an assisted rep adds
 * nothing, and its achievement is a smaller assistance, which the records
 * carry. So a plain bodyweight set and an assisted set both add zero, a
 * weighted pull-up adds its plate, and a hold or a run (reps null) adds zero
 * without a special case.
 *
 * Pure and browser-safe: no `server-only`, no Drizzle.
 */

/** The workout statuses whose sets count toward volume. */
export const VOLUME_WORKOUT_STATUSES = ["completed"] as const;

export type WorkoutStatus = "active" | "completed" | "abandoned";

/** Whether a workout in this status counts toward volume. */
export function countsTowardVolume(status: WorkoutStatus): boolean {
  return (VOLUME_WORKOUT_STATUSES as readonly WorkoutStatus[]).includes(status);
}

/** The fields of a logged set the rule reads. Loads arrive as numeric strings from the database. */
export type VolumeSet = {
  completed: boolean;
  isWarmup: boolean;
  reps: number | null;
  loadKg: string | number | null;
  addedLoadKg: string | number | null;
};

/** Kilograms one set adds: (load + added load) × reps, or zero for a set that does not count. */
export function setVolumeKg(set: VolumeSet): number {
  if (!set.completed || set.isWarmup || set.reps === null) return 0;

  return (Number(set.loadKg ?? 0) + Number(set.addedLoadKg ?? 0)) * set.reps;
}

/** Kilograms a finished workout's sets add, to the hundredth. */
export function volumeOfSets(sets: Iterable<VolumeSet>): number {
  let total = 0;
  for (const set of sets) total += setVolumeKg(set);

  return Math.round(total * 100) / 100;
}
