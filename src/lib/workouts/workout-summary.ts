import { profileToday } from "@/lib/dates/profile-today";
import { shiftDate } from "@/lib/cycles/start-date";
import { isValidTimeZone } from "@/lib/profile/timezone";
import type {
  SnapshotActiveSessionPayload,
  SnapshotTodayPlanPayload,
} from "@/lib/workouts/snapshot";

/**
 * What a workout amounted to, read off the projected session.
 *
 * Everything here is derived from the same session the logger renders, so the
 * finish sheet and the toast cannot report numbers the rows do not show. Nothing
 * is written: the summary is arithmetic over recorded sets.
 *
 * Personal records compare LOAD only. A heavier top set than the previous
 * session of the same exercise is what a lifter means by a PR; reps, time and
 * distance have no single comparable number across modalities yet, and a
 * "record" claimed on a fuzzier basis would be one to argue with mid-workout.
 * Only the plan's `previousPerformance` is consulted, which is the one earlier
 * session the snapshot carries offline (OFFLINE_SYNC.md §2).
 *
 * Browser-bundled: no `server-only`, no Drizzle.
 */

type ExerciseLog = SnapshotActiveSessionPayload["exerciseLogs"][number];
type SetLog = ExerciseLog["setLogs"][number];
type PlannedExercise = SnapshotTodayPlanPayload["plannedExercises"][number];
type PreviousSet = NonNullable<PlannedExercise["previousPerformance"]>["sets"][number];

export type PersonalRecord = {
  exerciseLogId: string;
  exerciseName: string;
  loadKg: number;
  previousLoadKg: number;
};

/** The two fields of a set row that decide how it counts. */
type CountedLog = {
  setLogs: readonly { setNumber: number; completed: boolean }[];
};

/**
 * Sets done against sets there are, by the one counting rule every screen uses
 * (PRODUCT_SPEC "Counting sets"): a planned set is one set, warm-ups included,
 * and a one-sided set is one set whose two sides share its number. It counts
 * as done once both sides are.
 *
 * The rows are not the sets: a one-sided exercise of three sets is six rows,
 * and counting rows made a workout announced as six sets open at nought of
 * nine. The SQL `completedSetCount()` applies the same rule, so History shows
 * the number the finish sheet showed.
 */
export function setTally(logs: readonly CountedLog[]): { done: number; total: number } {
  let done = 0;
  let total = 0;

  for (const log of logs) {
    const sets = new Map<number, boolean>();
    for (const row of log.setLogs) {
      sets.set(row.setNumber, (sets.get(row.setNumber) ?? true) && row.completed);
    }
    total += sets.size;
    for (const complete of sets.values()) if (complete) done += 1;
  }

  return { done, total };
}

/** Sets that were performed, counted over the whole session by `setTally`'s rule. */
export function completedSetCount(session: {
  exerciseLogs: readonly CountedLog[];
}): number {
  return setTally(session.exerciseLogs).done;
}

/**
 * Load moved, in kilograms: the sum of (load + added) × reps over completed
 * working sets.
 *
 * The external load only, the rule `readHeatmap` and `readWeeklyVolume` apply
 * in SQL, so the finish sheet agrees with the Overview tile. A plain bodyweight
 * set and an assisted set add nothing — the body is not weighed in and
 * assistance is not subtracted — and a weighted pull-up adds its plate. A set
 * with no reps contributes nothing, so timed and distance work, which have no
 * volume in this sense, are left out.
 */
export function volumeKg(session: SnapshotActiveSessionPayload): number {
  let total = 0;

  for (const log of session.exerciseLogs) {
    for (const set of log.setLogs) {
      if (!set.completed || set.isWarmup || set.reps === null) continue;

      total += externalLoadKg(set) * set.reps;
    }
  }

  return Math.round(total * 100) / 100;
}

function externalLoadKg(set: SetLog): number {
  return Number(set.loadKg ?? 0) + Number(set.addedLoadKg ?? 0);
}

/** Whole seconds since the workout started, never negative. */
export function elapsedSeconds(startedAt: string, nowMs: number): number {
  return Math.max(0, Math.floor((nowMs - Date.parse(startedAt)) / 1000));
}

/**
 * A running time for a workout, which can be far longer than anyone meant it to be.
 *
 * `m:ss` reads well up to the length of a long session and badly past it: a
 * workout left open overnight read "872:10". From 99 minutes on it is hours and
 * minutes, which is how a forgotten session is recognised at a glance.
 */
export function formatElapsed(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  if (whole < 99 * 60) {
    return `${String(Math.floor(whole / 60))}:${String(whole % 60).padStart(2, "0")}`;
  }

  const minutes = Math.floor(whole / 60);
  return `${String(Math.floor(minutes / 60))} h ${String(minutes % 60)} m`;
}

/** How long a workout can sit open before Today stops treating it as live. */
export const FORGOTTEN_AFTER_SECONDS = 12 * 3600;

/**
 * Idle time since the last logged set past which ending the workout offers to
 * end it at that set. Short enough that a forgotten session qualifies, long
 * enough that a long rest or a coffee never does.
 */
export const IDLE_END_OFFER_SECONDS = 3 * 3600;

/** Whether a workout has been open so long it was almost certainly forgotten. */
export function isForgotten(startedAt: string, nowMs: number): boolean {
  return elapsedSeconds(startedAt, nowMs) >= FORGOTTEN_AFTER_SECONDS;
}

/**
 * When the last completed set was logged, or null with none to point at.
 *
 * Never before the session started: a set stamped earlier than its own workout
 * is a clock that moved, not a time worth ending the workout at.
 */
export function lastSetCompletedAt(
  session: SnapshotActiveSessionPayload,
): string | null {
  const startedMs = Date.parse(session.startedAt);
  let latest: number | null = null;

  for (const log of session.exerciseLogs) {
    for (const set of log.setLogs) {
      if (!set.completed || set.completedAt === null) continue;

      const at = Date.parse(set.completedAt);
      if (Number.isNaN(at) || at < startedMs) continue;
      if (latest === null || at > latest) latest = at;
    }
  }

  return latest === null ? null : new Date(latest).toISOString();
}

/**
 * The moment ending "at the last set" would record, offered only when the gap
 * since that set is long enough that "now" would be a lie about the workout's
 * length. Null otherwise, and the default stays "now".
 */
export function endAtLastSetOffer(
  session: SnapshotActiveSessionPayload,
  nowMs: number,
): { at: string } | null {
  const at = lastSetCompletedAt(session);
  if (at === null) return null;

  return (nowMs - Date.parse(at)) / 1000 > IDLE_END_OFFER_SECONDS ? { at } : null;
}

/** "6:10 PM": the time of an instant, in the profile's zone when it has one. */
export function clockLabel(instant: string, zone: string | null | undefined): string {
  const usable = zone !== null && zone !== undefined && isValidTimeZone(zone);
  return new Date(instant).toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
    ...(usable ? { timeZone: zone } : {}),
  });
}

/**
 * "Started 6:10 PM", "Started yesterday 6:10 PM" or "Started Mon, Oct 12 6:10 PM":
 * when a workout began, with the day named when it is not today.
 *
 * Days are the profile's, the same ones Today's plan is cut in, so a workout
 * begun at 11 PM does not read as "yesterday" at 1 AM by a different clock.
 */
export function startedLabel(
  startedAt: string,
  now: Date,
  zone: string | null | undefined,
): string {
  const usable = zone !== null && zone !== undefined && isValidTimeZone(zone);
  const at = new Date(startedAt);
  const zoned = usable ? { timeZone: zone } : {};

  const time = clockLabel(startedAt, zone);

  const today = profileToday(zone, now);
  const day = profileToday(zone, at);
  if (day === today) return `Started ${time}`;
  if (day === shiftDate(today, -1)) return `Started yesterday ${time}`;

  const date = at.toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    ...zoned,
  });
  return `Started ${date} ${time}`;
}

/** The heaviest working-set load among these sets, or null when none carried one. */
export function bestLoadKg(sets: readonly (SetLog | PreviousSet)[]): number | null {
  let best: number | null = null;

  for (const set of sets) {
    if (set.isWarmup || set.loadKg === null) continue;
    if ("completed" in set && !set.completed) continue;

    const load = Number(set.loadKg);
    if (best === null || load > best) best = load;
  }

  return best;
}

/**
 * The previous session's best working load for the exercise this log is of.
 *
 * The previous session is looked up through the planned slot, and a
 * substitution keeps the slot while changing the exercise: that session is then
 * another lift's, and is not this one's record to beat or to be denied by. So
 * it counts only when it names the exercise being performed, as
 * `slotHistoryKg` does. Undefined when there is no previous session of this
 * exercise; null when there is one with no load in it.
 */
function previousBestKg(
  log: ExerciseLog,
  planned: PlannedExercise | null,
): number | null | undefined {
  const summary = planned?.previousPerformanceSummary;
  if (summary) {
    return summary.exerciseId === log.exerciseId
      ? summary.bestWorkingLoadKg
      : undefined;
  }
  const previous = planned?.previousPerformance ?? null;
  if (previous === null || previous.exerciseId !== log.exerciseId) return undefined;
  return bestLoadKg(previous.sets);
}

/**
 * The load a set has to beat to be a record for this exercise, right now.
 *
 * Both the previous session's best and the best already recorded in THIS
 * session count, so three sets at a new weight produce one toast rather than
 * three. Null when there is nothing to compare against: a first session of an
 * exercise, including the first on an exercise swapped into a slot, has no
 * record to break.
 */
export function recordThresholdKg(
  log: ExerciseLog,
  planned: PlannedExercise | null,
): number | null {
  const before = previousBestKg(log, planned);
  if (before == null) return null;

  const today = bestLoadKg(log.setLogs);
  return today === null ? before : Math.max(before, today);
}

/**
 * Every exercise whose best load today beat its previous session.
 *
 * Read for the finish sheet, over the whole session as it stands at the end.
 */
export function personalRecords(input: {
  session: SnapshotActiveSessionPayload;
  plannedFor: (log: ExerciseLog) => PlannedExercise | null;
  nameFor: (log: ExerciseLog) => string;
}): PersonalRecord[] {
  const records: PersonalRecord[] = [];

  for (const log of input.session.exerciseLogs) {
    const before = previousBestKg(log, input.plannedFor(log));
    const today = bestLoadKg(log.setLogs);
    if (before == null || today === null || today <= before) continue;

    records.push({
      exerciseLogId: log.id,
      exerciseName: input.nameFor(log),
      loadKg: today,
      previousLoadKg: before,
    });
  }

  return records;
}
