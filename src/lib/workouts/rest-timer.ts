import { plannedExerciseFor } from "./planned-exercise";
import type {
  SnapshotActiveSessionPayload,
  SnapshotTodayPlanPayload,
} from "./snapshot";

/**
 * How long the user has been resting, computed rather than counted.
 *
 * PWA.md §3 is unambiguous about why this module is arithmetic and not a
 * countdown: `setInterval` throttles or fully suspends when an iOS page is
 * backgrounded, so a decremented counter comes back from a screen lock having
 * quietly lost however many ticks it was denied — and it comes back looking
 * confident. Every answer here is recomputed from two absolute instants, which
 * is correct no matter how many ticks were dropped in between. A tick in this
 * design only decides when the screen is redrawn; it never decides what the
 * screen says.
 *
 * Pure, and separate from the component that renders it, because the accuracy
 * requirement (±2 s across a three-minute lock) is a property of this
 * arithmetic and can be tested by moving the clock rather than by holding a
 * phone.
 *
 * The anchor comes from the PROJECTED session, so it works with no network: a
 * queued `complete_set` carries the `completedAt` minted when the user tapped
 * (`set-operations.ts`), and `projectPendingOps` folds it onto the set. The rest
 * therefore starts at the tap, survives a refresh, and never waits on a drain.
 *
 * That instant is the device's own, at both ends. The applier stores the
 * payload's value verbatim (`sessions.ts`) and the snapshot hands it back as
 * ISO text, so a set that drains mid-rest is still measured from the moment the
 * user tapped, by the clock that minted it. A drain does not move the timer.
 */

type ActiveSession = SnapshotActiveSessionPayload;
type SetLog = ActiveSession["exerciseLogs"][number]["setLogs"][number];

/** The set the current rest is measured from, and how long that rest is. */
export type RestAnchor = {
  setId: string;
  exerciseLogId: string;
  /** When the set was completed, as the operation or the server recorded it. */
  completedAtMs: number;
  /** The plan's rest for that exercise, or the profile's default. */
  restSeconds: number;
};

export type RestState = {
  /** The rest being served, including any adjustment the user made. */
  totalSeconds: number;
  /** Never negative: an overrun is described by `overrunSeconds` instead. */
  remainingSeconds: number;
  overrunSeconds: number;
  isOver: boolean;
  /**
   * Whether the rest is so far past due that it is no longer a rest.
   *
   * Without this, opening a workout resumed an hour later would greet the user
   * with a spent timer they have to dismiss before they can read their sets.
   * The threshold is the rest's own length rather than a number of minutes
   * picked out of the air: a rest more overdue than it was long is not a rest
   * any more, it is just the last thing that happened.
   */
  isStale: boolean;
};

/**
 * The set the user most recently finished, anywhere in the workout.
 *
 * Across the whole session rather than per exercise, because a person rests
 * from the set they just did — and a per-exercise timer would go on counting on
 * a card they have already scrolled past while showing nothing on the one they
 * are actually working. Which exercise the anchor belongs to still decides how
 * LONG the rest is, so a per-exercise override is honoured either way.
 *
 * A set is only a candidate if it is both completed AND carries an instant to
 * measure from — both halves, not either. `add_set` can write a row with one
 * and not the other (`active-session.ts`), and the snapshot schema permits it:
 * a completion with no instant would rest from `NaN`, and an instant on a set
 * that was never completed is not a rest anyone is owed.
 */
export function restAnchorFor(input: {
  session: ActiveSession;
  plan: SnapshotTodayPlanPayload | null;
  defaultRestSeconds: number;
}): RestAnchor | null {
  const { session, plan, defaultRestSeconds } = input;
  let anchor: RestAnchor | null = null;

  for (const log of session.exerciseLogs) {
    for (const set of log.setLogs) {
      const completedAtMs = completionInstant(set);
      if (completedAtMs === null) continue;
      if (anchor !== null && completedAtMs <= anchor.completedAtMs) continue;

      anchor = {
        setId: set.id,
        exerciseLogId: log.id,
        completedAtMs,
        restSeconds: restSecondsFor({ plan, log, defaultRestSeconds }),
      };
    }
  }

  return anchor;
}

/**
 * How long the rest after a set of this exercise is (`PRODUCT_SPEC` §13).
 *
 * Three sources in order: the group the exercise belongs to, then the exercise's
 * own `restSeconds`, then the profile default.
 *
 * The group case is the one that matters, and it is here rather than in D4 with
 * the rest of the superset work because the manual cycle builder can already
 * save a superset day (`day-card.tsx` appends `kind: "superset"`) and D2 already
 * lets its sets be completed. §13 asks for rest AFTER THE LAST exercise of a
 * group, which is most of what makes a superset a superset — so a timer that
 * served a full rest between A1 and A2 would not be an unimplemented feature,
 * it would be a wrong answer given against workouts a user can build today.
 * The snapshot already carries every input this needs (§2 embeds `groups` and
 * `groupPosition` for exactly this reason); only the rule was missing.
 *
 * Zero is the honest answer between partners: no rest is owed, so no timer is
 * shown, and the set rows are what the user should be looking at.
 */
export function restSecondsFor(input: {
  plan: SnapshotTodayPlanPayload | null;
  log: Pick<ActiveSession["exerciseLogs"][number], "plannedExerciseId" | "exerciseId">;
  defaultRestSeconds: number;
}): number {
  const { plan, log, defaultRestSeconds } = input;

  const planned = plannedExerciseFor(plan, log);
  if (planned === null) return defaultRestSeconds;

  const group =
    planned.groupId === null
      ? undefined
      : plan?.groups.find((candidate) => candidate.id === planned.groupId);

  if (group !== undefined && group.kind !== "normal") {
    const positions = (plan?.plannedExercises ?? [])
      .filter((candidate) => candidate.groupId === group.id)
      .map((candidate) => candidate.groupPosition ?? 0);
    const last = Math.max(...positions);

    if ((planned.groupPosition ?? 0) < last) return 0;

    return group.restSecondsAfter ?? planned.restSeconds ?? defaultRestSeconds;
  }

  return planned.restSeconds ?? defaultRestSeconds;
}

function completionInstant(set: SetLog): number | null {
  if (!set.completed || set.completedAt === null) return null;

  const parsed = Date.parse(set.completedAt);
  return Number.isNaN(parsed) ? null : parsed;
}

/**
 * The rest as it stands at `now`.
 *
 * `startedAtMs` is what Restart moves and `addedSeconds` is what the adjust
 * controls move; both are absolute, so neither turns this into a counter. A
 * user who trims the rest below zero gets zero rather than a negative total —
 * "no rest" is a coherent request, a rest of minus thirty seconds is not.
 */
export function restStateAt(input: {
  anchor: RestAnchor;
  now: number;
  addedSeconds?: number;
  startedAtMs?: number | null;
}): RestState {
  const { anchor, now } = input;

  const totalSeconds = Math.max(0, anchor.restSeconds + (input.addedSeconds ?? 0));
  const startedAtMs = input.startedAtMs ?? anchor.completedAtMs;

  /**
   * Never negative, which is not a defensive clamp but the answer to a state
   * the caller genuinely reaches.
   *
   * `now` is whatever the last redraw read, and redraws stop when a rest ends —
   * so the reading a component holds can be older than the set that starts the
   * NEXT rest, and the raw subtraction would report a rest longer than the one
   * being served. It is the same instant on the same device's clock in both
   * cases, so a reading that predates the completion can only mean a stale one,
   * and the honest reading of a rest that has not begun elapsing is zero.
   */
  const elapsedSeconds = Math.max(0, (now - startedAtMs) / 1000);

  // Rounded up so a rest that has just started reads as its full length rather
  // than as one second less than the user asked for.
  const remainingSeconds = Math.max(0, Math.ceil(totalSeconds - elapsedSeconds));
  const overrunSeconds = Math.max(0, Math.floor(elapsedSeconds - totalSeconds));

  /**
   * Measured against the longer of the rest being served and the rest that was
   * planned, so that trimming cannot make the timer disappear.
   *
   * Against `totalSeconds` alone, a few taps of −15 s on a rest already two
   * minutes old drop the total below half the elapsed time and the whole bar
   * retires mid-tap — taking the +15 s that would undo it with it. Shortening a
   * rest is an adjustment; it should not be an unrepeatable way of dismissing
   * one, and Skip already exists for people who mean that.
   */
  const staleAfterSeconds = Math.max(totalSeconds, anchor.restSeconds) * 2;

  return {
    totalSeconds,
    remainingSeconds,
    overrunSeconds,
    isOver: remainingSeconds === 0,
    isStale: elapsedSeconds >= staleAfterSeconds,
  };
}

/** `m:ss`, which is how a rest is read at arm's length. */
export function formatRest(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  const minutes = Math.floor(whole / 60);

  return `${minutes}:${String(whole % 60).padStart(2, "0")}`;
}
