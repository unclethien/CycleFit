import type { RatedSet } from "@/domain/progression/effort";
import type {
  ExerciseModality,
  HistorySetRow,
  PlannedTargets,
} from "@/domain/progression/from-cyclefit";
import type { Policy, Unit } from "@/domain/progression/policies";
import type { PlannedSets } from "@/domain/workouts/planned-set-prescription";

/**
 * What a cycle review is computed from.
 *
 * Plain records, assembled by the service from `training_cycles`,
 * `workout_days`, `planned_exercises`, `workout_sessions`, `exercise_logs`,
 * `set_logs` and `daily_checkins`. The set row is the same shape the engine's
 * own history query already returns (`HistorySetRow`), plus the effort the user
 * rated the set with, so the review and the prescription read one row type and
 * cannot disagree about what a set was.
 *
 * Pure: no Drizzle, no `server-only`, no clock. Every calendar decision is made
 * from `timeZone` and the window the cycle itself states, so the same input
 * always produces the same review.
 */

/** Mirrors `workout_session_status`; the domain must not import the schema. */
export type ReviewSessionStatus = "active" | "completed" | "abandoned";

/** One `set_logs` row, plus its rating. The engine's fields are derived. */
export type ReviewSetInput = Omit<
  HistorySetRow,
  "exerciseId" | "sessionId" | "startedAt" | "painFlag"
> &
  RatedSet;

/** A history row with everything the engine and the effort scale both need. */
export type ReviewHistoryRow = HistorySetRow & RatedSet;

/** One `exercise_logs` row: what was actually performed in one session. */
export type ReviewExerciseLogInput = {
  id: string;
  targetSnapshot?: unknown;
  /** Null for an exercise added mid-workout; the slot a substitution replaced. */
  plannedExerciseId: string | null;
  /** What was performed, which a substitution changes. */
  exerciseId: string;
  substituted: boolean;
  painFlag: boolean;
  sets: readonly ReviewSetInput[];
};

export type ReviewSessionInput = {
  id: string;
  startContext?: unknown;
  /** Null for an ad-hoc workout, or a day an edit removed from the cycle. */
  workoutDayId: string | null;
  status: ReviewSessionStatus;
  startedAt: string | Date;
  completedAt: string | Date | null;
  exerciseLogs: readonly ReviewExerciseLogInput[];
};

/** A planned exercise as the review reads it: its plan and its own facts. */
export type ReviewPlannedExerciseInput = {
  id: string;
  exerciseId: string;
  /** Order within the day. */
  position: number;
  name: string;
  modality: ExerciseModality;
  /**
   * `exercises.assisted`. An assisted exercise records assistance and never a
   * load, so the engine reads a maximum-based rule on it as no automatic
   * progression. Absent reads as not assisted.
   */
  assisted?: boolean | undefined;
  /** Slugs of the `role = 'target'` muscle groups; drives the default step. */
  targetMuscleSlugs: readonly string[];
  targets: PlannedTargets;
  /** Individual set targets when the plan states them, else null. */
  plannedSets: PlannedSets | null;
};

export type ReviewDayInput = {
  id: string;
  /** 0-18 within the cycle (a first cycle runs up to 19 days), after any rotation. */
  dayOffset: number;
  isRest: boolean;
  estimatedMinutes: number | null;
  plannedExercises: readonly ReviewPlannedExerciseInput[];
};

/** One `daily_checkins` row: already a local calendar date, never an instant. */
export type ReviewCheckinInput = {
  date: string;
  soreness: number | null;
};

export type ReviewCycleInput = {
  startsOn: string;
  endsOn: string;
  /** The zone the window is read in, resolved before it gets here. */
  timeZone: string;
  /** The unit the engine works in; only the `why` copy and steps see it. */
  unit?: Unit | undefined;
  /** The cycle-wide default policy, used when an exercise states none. */
  cyclePolicy?: Policy | null | undefined;
  days: readonly ReviewDayInput[];
  sessions: readonly ReviewSessionInput[];
  checkins: readonly ReviewCheckinInput[];
  /** Personal records achieved inside the window; passed straight through. */
  records: number;
};

/**
 * Formatters are cached because one review reads a calendar date for every
 * session in the window and builds the same formatter each time otherwise.
 */
const formatters = new Map<string, Intl.DateTimeFormat>();

/**
 * The same rules `src/server/time/zone.ts` applies, copied rather than imported
 * because that module is `server-only` and reads validated env.
 *
 * An unusable zone throws instead of falling back: the stored review records
 * the zone its numbers were framed in, and quietly reading the window in UTC
 * instead would change which days those numbers covered without saying so.
 * The caller resolves the zone first, so this is a programming error, not a
 * bad row.
 */
function formatterFor(timeZone: string): Intl.DateTimeFormat {
  const cached = formatters.get(timeZone);
  if (cached) return cached;
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
  } catch {
    throw new RangeError(
      `Cannot compute a review in "${timeZone}": not a zone Intl recognises.`,
    );
  }
  formatters.set(timeZone, formatter);
  return formatter;
}

/** The instant as a UTC ISO string, whatever shape it arrived in. */
export function instantOf(value: string | Date): string {
  const date = typeof value === "string" ? new Date(value) : value;
  const time = date.getTime();
  if (!Number.isFinite(time)) {
    throw new RangeError(`Not an instant: ${String(value)}`);
  }
  return new Date(time).toISOString();
}

/**
 * The calendar date an instant falls on in a zone. `en-CA` formats as
 * `YYYY-MM-DD`, the shape the `date` columns and the window both use, so the
 * comparison is a string comparison and no offset arithmetic is involved —
 * which is what makes an hour that repeats on a DST night still one day.
 */
export function localDateOf(instant: string | Date, timeZone: string): string {
  return formatterFor(timeZone).format(new Date(instantOf(instant)));
}

/** Inclusive on both ends: `endsOn` is the cycle's last day, not its bound. */
export function isWithinWindow(
  date: string,
  window: { startsOn: string; endsOn: string },
): boolean {
  return date >= window.startsOn && date <= window.endsOn;
}

/**
 * The cycle's sessions whose local start date falls inside the window, oldest
 * first. A session started before the cycle opened or after it closed is not
 * part of what the review reports, however it came to carry the cycle's id.
 */
export function sessionsInWindow(input: ReviewCycleInput): ReviewSessionInput[] {
  return input.sessions
    .filter((session) =>
      isWithinWindow(localDateOf(session.startedAt, input.timeZone), input),
    )
    .sort(
      (a, b) =>
        instantOf(a.startedAt).localeCompare(instantOf(b.startedAt)) ||
        a.id.localeCompare(b.id),
    );
}

/** The window's finished sessions: the only ones any completion metric reads. */
export function completedSessionsInWindow(
  input: ReviewCycleInput,
): ReviewSessionInput[] {
  return sessionsInWindow(input).filter((session) => session.status === "completed");
}

/** The window's check-ins, which is what "no check-ins" is decided from. */
export function checkinsInWindow(input: ReviewCycleInput): ReviewCheckinInput[] {
  return input.checkins
    .filter((checkin) => isWithinWindow(checkin.date, input))
    .sort((a, b) => a.date.localeCompare(b.date));
}

/** The cycle's days in the order they are performed. */
export function daysInOrder(input: ReviewCycleInput): ReviewDayInput[] {
  return [...input.days].sort(
    (a, b) => a.dayOffset - b.dayOffset || a.id.localeCompare(b.id),
  );
}

/** A day's planned exercises in the order they are performed. */
export function plannedInOrder(day: ReviewDayInput): ReviewPlannedExerciseInput[] {
  return [...day.plannedExercises].sort(
    (a, b) => a.position - b.position || a.id.localeCompare(b.id),
  );
}

/**
 * One log's sets as history rows. The four fields the engine reads off the row
 * — exercise, session, instant, pain — are taken from the log and the session
 * rather than trusted per row, so a caller cannot key a row to the wrong
 * exercise and have it grouped as another exercise's history.
 */
export function historyRowsOf(
  session: ReviewSessionInput,
  log: ReviewExerciseLogInput,
): ReviewHistoryRow[] {
  const startedAt = instantOf(session.startedAt);
  const sets: readonly ReviewSetInput[] = log.sets.length
    ? log.sets
    : [
        {
          setNumber: 0,
          isWarmup: false,
          completed: false,
          loadKg: null,
          addedLoadKg: null,
          assistedLoadKg: null,
          reps: null,
          durationSeconds: null,
          rir: null,
          rpe: null,
        },
      ];
  return sets.map((set) => ({
    ...set,
    exerciseId: log.exerciseId,
    exerciseLogId: log.id,
    targetSnapshot: log.targetSnapshot,
    sessionId: session.id,
    startedAt,
    painFlag: log.painFlag,
  }));
}

/** A working set that was actually performed; warm-ups are never counted. */
export function isCompletedWorkingSet(set: {
  isWarmup: boolean;
  completed: boolean;
}): boolean {
  return !set.isWarmup && set.completed;
}
