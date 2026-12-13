import { formatMoveDate } from "@/features/cycles/move-date";
import { dayDate, formatDateRange } from "@/lib/cycles/describe";
import { renderWhy } from "@/lib/progression/why-copy";
import {
  isKnownPlanEditMode,
  type EditPreview,
  type EndPreview,
  type ExtendPreview,
  type RewritePreview,
  type KnownPlanEditMode,
  type PlanEditChange,
  type ResetPreview,
  type CatchUpPreview,
  type ReschedulePreview,
  type RestDayPreview,
  type SwapPreview,
} from "@/lib/cycles/plan-change-client";

/**
 * What a plan change would do, in the server's own words.
 *
 * One presentational module for all three previews, so a change reviewed from
 * the Today card, the plan screen and a coach proposal reads the same way. It
 * renders only what the preview carries: nothing here recomputes a date, a
 * rotation or a target, because a screen that derives its own numbers can
 * disagree with the ones about to be written. Dates are only put into words,
 * one way everywhere ("Push: today → Thu, Oct 16"), against the preview's own
 * `today`.
 */

/** Where an edit's values came from — different authority, said out loud. */
const MODE_LABELS: Record<KnownPlanEditMode, string> = {
  permission: "App’s computed option",
  user_explicit: "Your confirmed values",
  substitute: "Exercise swap",
  coach_targets: "Coach’s edit",
  add_exercise: "Added exercise",
  remove_exercise: "Removed exercise",
};

const MODE_TITLES: Record<KnownPlanEditMode, string> = {
  permission:
    "Computed by the app from your logged sets. The coach could only pick it.",
  user_explicit: "The exact values you typed and confirmed, not a suggestion.",
  substitute: "A different exercise in the same slot, from the app’s candidates.",
  coach_targets:
    "Values the coach wrote, held by the app to its limits and to your logged weights.",
  add_exercise: "An exercise the coach added from the app’s candidates.",
  remove_exercise: "An exercise the coach took off the day.",
};

const UNKNOWN_MODE_TITLE =
  "A kind of change this version of the app has no name for. Update the app to see where its values came from.";

export function SkipPreviewDetails({
  preview,
  testId,
}: {
  preview: RestDayPreview;
  testId?: string;
}) {
  const consecutive = preview.consecutiveWorkouts[0];
  const date = (value: string) => formatMoveDate(value, preview.today);
  return (
    <>
      <ul className="nx-moves" data-testid={testId}>
        {preview.moves.map((move) => (
          <li key={move.workoutDayId}>{moveLine(move, date)}</li>
        ))}
      </ul>
      {consecutive ? (
        <p className="nx-moves-note">
          This makes {consecutive.days} workouts in a row from{" "}
          {date(consecutive.startsOn)}.
        </p>
      ) : null}
    </>
  );
}

/**
 * What a swap would do, said in both directions.
 *
 * Both moves are listed rather than one: "Tuesday's workout moves to Friday"
 * describes half of an exchange, and the half it leaves out is the one that
 * surprises people. When a workout is sent onto a date that has already passed
 * — which pairing a missed day with a later one does — that is called out on
 * its own line, because it is the consequence a user is least likely to have
 * pictured and the one they agreed to be told about.
 */
export function SwapPreviewDetails({
  preview,
  testId,
}: {
  preview: SwapPreview;
  testId?: string;
}) {
  const intoPast = preview.moves.filter((move) => move.landsInPast);
  const date = (value: string) => formatMoveDate(value, preview.today);
  return (
    <>
      <ul className="nx-moves" data-testid={testId}>
        {preview.moves.map((move) => (
          <li key={move.workoutDayId}>{moveLine(move, date)}</li>
        ))}
      </ul>
      {intoPast.map((move) => (
        <p
          key={move.workoutDayId}
          className="nx-moves-warn"
          data-testid="swap-lands-in-past"
        >
          {move.name ?? "Workout"} moves back to {date(move.toDate)}, a date that has
          already passed. You cannot train it on that day. This is a swap, not a shift.
        </p>
      ))}
    </>
  );
}

/**
 * What a rearrangement of the remaining days would do.
 *
 * Every day that changes date gets its own line, in the order the calendar
 * will read afterwards. Nothing moves into the past, so there is no warning to
 * give for that; the one thing worth saying outright is that the workouts
 * themselves are left alone, since a long list of moves can read like a new
 * plan.
 */
export function ReschedulePreviewDetails({
  preview,
  testId,
}: {
  preview: ReschedulePreview;
  testId?: string;
}) {
  const date = (value: string) => formatMoveDate(value, preview.today);
  return (
    <>
      <ul className="nx-moves" data-testid={testId}>
        {preview.moves.map((move) => (
          <li key={move.workoutDayId}>{moveLine(move, date)}</li>
        ))}
      </ul>
      <p className="nx-moves-note">
        Only the dates change. Every workout keeps its exercises.
      </p>
    </>
  );
}

/**
 * What bringing a skipped day to today would do.
 *
 * Every day that moves gets its line, in calendar order, so the slide reads as
 * it will happen: the missed workout onto today, the days after it a day later,
 * the rest day onto the missed date. When no rest day was left to take the
 * missed date, the cycle's last workout does, where it cannot be trained; that
 * is said on its own line, in plain words, because it is the one consequence of
 * a catch-up that costs something. Dates and names are the preview's own.
 */
export function CatchUpPreviewDetails({
  preview,
  testId,
}: {
  preview: CatchUpPreview;
  testId?: string;
}) {
  const date = (value: string) => formatMoveDate(value, preview.today);
  const { dropped, missedDate } = preview.catchUp;
  return (
    <>
      <ul className="nx-moves" data-testid={testId}>
        {preview.moves.map((move) => (
          <li key={move.workoutDayId}>{moveLine(move, date)}</li>
        ))}
      </ul>
      {dropped === null ? null : (
        <p className="nx-moves-warn" data-testid="catch-up-dropped">
          There is no rest day left in this plan to take {date(missedDate)}, so{" "}
          {dropped.name ?? "the last workout"} moves back to it and will not happen this
          cycle.
        </p>
      )}
      <p className="nx-moves-note">
        Only the dates change. Every workout keeps its exercises.
      </p>
    </>
  );
}

/** `Push: today → Thu, Oct 16`: one line per day that moves. */
function moveLine(
  move: { name: string | null; isRest: boolean; fromDate: string; toDate: string },
  date: (value: string) => string,
): string {
  const day = move.isRest ? "Rest day" : (move.name ?? "Workout");
  return `${day}: ${date(move.fromDate)} → ${date(move.toDate)}`;
}

/**
 * What a reset would do, and what the lifter asked of the new plan.
 *
 * The wish is shown as typed, as plain text, so the lifter can read the
 * replacement against it: a model may not honour it, and a standard plan
 * written without a model never sees it. The start day and the cost of
 * archiving a trained plan are the preview's, from the server, in fixed words.
 */
export function ResetPreviewDetails({
  preview,
  wish,
}: {
  preview: ResetPreview;
  wish?: string | undefined;
}) {
  const dates = formatDateRange(preview.currentStartsOn, preview.currentEndsOn);
  const { loggedWorkouts } = preview;
  return (
    <>
      <p className="nx-moves-note">
        Your current plan ({dates}) stays in place until you approve a replacement.
        Nothing is archived yet.
      </p>
      <p className="nx-moves-note" data-testid="reset-starts">
        Starts {dayDate(preview.startsOn, 0) || preview.startsOn}
        {preview.startWith ? ` with ${preview.startWith}` : ""}
      </p>
      {loggedWorkouts > 0 ? (
        <p className="nx-moves-note" data-testid="reset-consequence">
          {`Your ${String(loggedWorkouts)} logged ${loggedWorkouts === 1 ? "workout stays" : "workouts stay"} in history; your current plan won't get a review.`}
        </p>
      ) : null}
      {wish ? (
        <p className="nx-moves-note" data-testid="reset-asked-for">
          Asked for: {wish}
        </p>
      ) : null}
    </>
  );
}

/**
 * The line a draft carries when it was asked to open on a named session and
 * could not: the plan kept its own order. Fixed words around two day names, so
 * nothing the model wrote reaches it.
 */
export function StartWithUnmetNote({
  unmet,
  className = "nx-moves-note",
  subject = "this plan starts",
}: {
  unmet: { requested: string; actual: string | null };
  className?: string;
  /** What starts with the other session, verb included: "this plan starts", "the new days start". */
  subject?: string;
}) {
  return (
    <p className={className} data-testid="start-with-unmet">
      {unmet.actual === null
        ? `Couldn't start with ${unmet.requested}.`
        : `Couldn't start with ${unmet.requested}; ${subject} with ${unmet.actual}.`}
    </p>
  );
}

/**
 * What ending the plan keeps and what it gives up, in the app's own words.
 *
 * The count is the preview's, from the sessions the server read, and the rest
 * is fixed text: this line is the guard on a destructive proposal, so nothing a
 * model wrote can appear in it.
 */
export function EndPreviewDetails({ preview }: { preview: EndPreview }) {
  const { loggedWorkouts } = preview;
  return (
    <p className="nx-moves-note" data-testid="end-consequence">
      {loggedWorkouts === 0
        ? "Nothing is logged on this plan. It moves to your ended plans and won't get a review."
        : `Your ${String(loggedWorkouts)} logged ${loggedWorkouts === 1 ? "workout stays" : "workouts stay"} in history; this plan won't get a review.`}
    </p>
  );
}

/**
 * What an extension adds: how many days, which workouts fall on which dates, and
 * the day the plan then ends. Every figure is the server's from the preview, and
 * the sentence is fixed text, so nothing a model wrote can appear in it.
 */
export function ExtendPreviewDetails({
  preview,
  testId,
}: {
  preview: ExtendPreview;
  testId?: string;
}) {
  const date = (value: string) => formatMoveDate(value, preview.today);
  const workouts = preview.days.filter((day) => !day.isRest);
  const count = preview.days.length;
  return (
    <>
      <p className="nx-moves-note" data-testid="extend-adds">
        Adds {String(count)} {count === 1 ? "day" : "days"}
        {workouts.length > 0 ? ":" : "."}
      </p>
      <ul className="nx-moves" data-testid={testId}>
        {workouts.map((day) => (
          <li key={day.dayOffset}>
            {day.name ?? "Workout"}: {date(day.date)}
          </li>
        ))}
      </ul>
      <p className="nx-moves-note" data-testid="extend-ends">
        The plan then ends {date(preview.endsOn)}.
      </p>
      <p className="nx-moves-note">
        Each new week repeats the week before it, with starting weights from your own
        recent sets. Days you have already trained stay as they are.
      </p>
    </>
  );
}

/**
 * The days a rewrite would plan again, and what the lifter asked of them. The
 * days are the server's; the wish is shown as typed, because the planner may
 * not follow it fully.
 */
export function RewritePreviewDetails({
  preview,
  wish,
  startWith,
  testId,
}: {
  preview: RewritePreview;
  wish?: string | undefined;
  /**
   * The session the new days were asked to open with. The caller leaves it out
   * when it knows they do not, so the card never claims what the plan does not.
   */
  startWith?: string | undefined;
  testId?: string;
}) {
  const date = (value: string) => formatMoveDate(value, preview.today);
  return (
    <>
      <ul className="nx-moves" data-testid={testId}>
        {preview.dates.map((day) => (
          <li key={day.dayOffset}>
            {day.name ?? "Workout"}: {date(day.date)}
          </li>
        ))}
      </ul>
      <p className="nx-moves-note">
        Days behind you and workouts you have trained stay as they are. Nothing changes
        until you approve the new days.
      </p>
      {startWith ? (
        <p className="nx-moves-note" data-testid="rewrite-starts-with">
          Starts with {startWith}
        </p>
      ) : null}
      {wish ? (
        <p className="nx-moves-note" data-testid="rewrite-asked-for">
          Asked for: {wish}
        </p>
      ) : null}
    </>
  );
}

export function EditPreviewDetails({
  preview,
  testId,
}: {
  preview: EditPreview;
  testId?: string;
}) {
  return (
    <div data-testid={testId}>
      <ul className="nx-change-list">
        {preview.changes.map((change) => (
          <li key={change.plannedExerciseId} className="nx-change">
            <div className="nx-change-head">
              <span className="nx-change-name">{change.exerciseName}</span>
              {isKnownPlanEditMode(change.mode) ? (
                <span className="nx-chip" title={MODE_TITLES[change.mode]}>
                  {MODE_LABELS[change.mode]}
                </span>
              ) : (
                <span className="nx-chip" title={UNKNOWN_MODE_TITLE}>
                  Other change
                </span>
              )}
            </div>
            {isCoachLineMode(change.mode) ? (
              <p className="nx-change-line" data-testid="plan-edit-line">
                {editLine(change, preview.unit)}
              </p>
            ) : (
              <>
                <div className="nx-change-sub">Day {change.dayOffset + 1}</div>
                <ChangeRows change={change} unit={preview.unit} />
              </>
            )}
            {change.why && change.why.length > 0 ? (
              <p className="nx-change-why" data-testid="plan-edit-why">
                {whyText(change.why)}
              </p>
            ) : null}
          </li>
        ))}
      </ul>
      {preview.warnings.length > 0 ? (
        <ul className="nx-changes-warnings" data-testid="plan-edit-warnings">
          {preview.warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/**
 * An edit that changes nothing, said as what stays: "Keep Lateral Raise at
 * 3 × 8–12, 45 kg". The caller decides it is one; this only words it.
 */
export function UnchangedEditDetails({
  preview,
  testId,
}: {
  preview: EditPreview;
  testId?: string;
}) {
  return (
    <ul className="nx-moves" data-testid={testId}>
      {preview.changes.map((change) => (
        <li key={change.plannedExerciseId}>
          Keep {change.exerciseName} at {keepText(change.after, preview.unit)}
        </li>
      ))}
    </ul>
  );
}

/** "3 × 8–12, 45 kg": a bundle as the target it keeps. */
function keepText(bundle: PlanEditChange["after"], unit: EditPreview["unit"]): string {
  const amount =
    bundle.targetDurationSeconds !== null
      ? duration(bundle.targetDurationSeconds)
      : reps(bundle);
  const shape =
    bundle.sets === null
      ? amount
      : amount === NONE
        ? `${String(bundle.sets)} sets`
        : `${String(bundle.sets)} × ${amount}`;
  return bundle.targetLoad === null
    ? shape
    : `${shape}, ${load(bundle.targetLoad, unit)}`;
}

const COACH_LINE_MODES = ["coach_targets", "add_exercise", "remove_exercise"];
const isCoachLineMode = (mode: string): boolean => COACH_LINE_MODES.includes(mode);

/** The weekday a change falls on, from the date the server wrote ("Tue"), else its day number. */
function dayLabel(change: PlanEditChange): string {
  if (change.date === undefined) return `day ${String(change.dayOffset + 1)}`;
  return new Date(`${change.date}T00:00:00Z`).toLocaleDateString("en-US", {
    weekday: "short",
    timeZone: "UTC",
  });
}

/** "3×12 at 80 kg": what a bundle prescribes, in one phrase. */
function bundleText(
  bundle: PlanEditChange["before"],
  unit: EditPreview["unit"],
): string {
  const amount =
    bundle.targetDurationSeconds !== null
      ? duration(bundle.targetDurationSeconds)
      : reps(bundle);
  const shape =
    bundle.sets === null
      ? amount
      : amount === NONE
        ? `${String(bundle.sets)} sets`
        : `${String(bundle.sets)}×${amount}`;
  return bundle.targetLoad === null
    ? shape
    : `${shape} at ${load(bundle.targetLoad, unit)}`;
}

/** One line per coach edit, as the user would say it. */
function editLine(change: PlanEditChange, unit: EditPreview["unit"]): string {
  if (change.mode === "add_exercise")
    return `Add ${change.exerciseName} ${bundleText(change.after, unit)} on ${dayLabel(change)}`;
  if (change.mode === "remove_exercise")
    return `Remove ${change.exerciseName} from ${dayLabel(change)}`;
  return `${change.exerciseName}: ${bundleText(change.after, unit)} (was ${bundleText(change.before, unit)})`;
}

/** The before/after rows, listing only what actually changes. */
function ChangeRows({
  change,
  unit,
}: {
  change: PlanEditChange;
  unit: EditPreview["unit"];
}) {
  const rows = differences(change, unit);
  if (rows.length === 0)
    return (
      <p className="nx-change-why">
        {change.before.exerciseId === change.after.exerciseId
          ? "Its sets, reps and load stay as they are."
          : "The exercise changes; its sets, reps and rest stay as they are."}
      </p>
    );

  return (
    <dl className="nx-change-fields">
      {rows.map((row) => (
        <div key={row.label} className="nx-change-row">
          <dt>{row.label}</dt>
          <dd>
            <span
              className="nx-change-was"
              data-testid={`plan-edit-before-${row.label.toLowerCase()}`}
            >
              {row.before}
            </span>
            {" → "}
            <span
              className="nx-change-now"
              data-testid={`plan-edit-after-${row.label.toLowerCase()}`}
            >
              {row.after}
            </span>
          </dd>
        </div>
      ))}
    </dl>
  );
}

function differences(
  change: PlanEditChange,
  unit: EditPreview["unit"],
): { label: string; before: string; after: string }[] {
  const rows: { label: string; before: string; after: string }[] = [];
  const add = (label: string, before: string, after: string) => {
    if (before !== after) rows.push({ label, before, after });
  };
  add("Sets", plain(change.before.sets), plain(change.after.sets));
  add("Reps", reps(change.before), reps(change.after));
  add(
    "Load",
    load(change.before.targetLoad, unit),
    load(change.after.targetLoad, unit),
  );
  add(
    "Time",
    duration(change.before.targetDurationSeconds),
    duration(change.after.targetDurationSeconds),
  );
  return rows;
}

const NONE = "—";

function plain(value: number | null): string {
  return value === null ? NONE : String(value);
}

function reps(bundle: PlanEditChange["before"]): string {
  const min = bundle.repMin ?? bundle.repMax;
  const max = bundle.repMax ?? bundle.repMin;
  if (min === null || max === null) return NONE;
  return min === max ? String(min) : `${String(min)}–${String(max)}`;
}

function load(value: number | null, unit: EditPreview["unit"]): string {
  return value === null ? NONE : `${String(value)} ${unit}`;
}

function duration(value: number | null): string {
  return value === null ? NONE : `${String(value)} s`;
}

/** The engine's reason as a sentence: its template with the numbers filled in. */
function whyText(why: readonly (string | number)[]): string | null {
  const [template, ...args] = why;
  return typeof template === "string" ? renderWhy([template, ...args]) : null;
}
