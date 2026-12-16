import Link from "next/link";

import { Icon } from "@/components/icon";
import { Row, Section } from "@/components/nx";
import { TargetText } from "@/components/target-text";
import {
  deferredSlotIdsOf,
  timeBudgetOf,
} from "@/domain/workouts/session-start-context";
import { entryUnitFor, fromKilograms } from "@/lib/workouts/load-units";
import { setVariantFor } from "@/lib/workouts/modality";
import {
  formatSessionDate,
  formatSessionDuration,
  formatSessionTime,
  statusLabel,
} from "@/lib/workouts/session-display";
import { summarizeSetMeasurements } from "@/lib/workouts/set-summary";
import { formatTarget, type TargetForm } from "@/lib/workouts/target-copy";
import { setTally } from "@/lib/workouts/workout-summary";
import type { SessionDetail } from "@/server/repositories/session-history";

/**
 * `/history/[sessionId]`: one workout as it was performed (§27 journey 14),
 * read as a record.
 *
 * Nothing here edits. §17 keeps history from being silently changed, and
 * there is no operation that rewrites a finished session; the logger's
 * substitution notice exists because the one change history does take is the
 * user's own, announced when it happens.
 *
 * Every planned set is listed, done or not. Three of five done is a workout
 * cut short, and the blank rows are what says so; a set count alone cannot.
 */

type Exercise = SessionDetail["exercises"][number];
type LoggedSet = Exercise["sets"][number];
type TargetSet = NonNullable<Exercise["targetSnapshot"]>["sets"][number];
type Side = LoggedSet["side"];
type Unit = ReturnType<typeof entryUnitFor>;

export function SessionDetailScreen({
  session,
  unitSystem,
}: {
  session: SessionDetail;
  unitSystem: "imperial" | "metric";
}) {
  const unit = entryUnitFor(unitSystem);
  const duration = formatSessionDuration(session.startedAt, session.completedAt);
  // Sets, not rows, as the History list counts them: a one-sided set is one
  // set, done once both sides are.
  const completedSets = setTally(
    session.exercises.map((exercise) => ({ setLogs: exercise.sets })),
  ).done;
  const budget = timeBudgetOf(session.startContext);
  const deferredIds = new Set(deferredSlotIdsOf(session.startContext));
  const deferred =
    session.startContext?.baseSlots.filter((slot) => deferredIds.has(slot.id)) ?? [];

  const meta = [
    formatSessionDate(session.startedAt, session.timezone),
    formatSessionTime(session.startedAt, session.timezone),
    statusLabel(session.status, completedSets),
    ...(duration === null ? [] : [duration]),
  ].join(" · ");

  return (
    <main className="nx-page">
      <header className="nx-pagehdr">
        {/* To the Stats History tab directly: `/history` only redirects
            there, and a back button seen bouncing is a broken one. */}
        <Link
          href="/stats?tab=history"
          className="nx-iconbtn"
          aria-label="Back to history"
          data-testid="detail-history-link"
        >
          <Icon name="chevronLeft" />
        </Link>
        <div>
          <h1>{session.dayName ?? "Unplanned workout"}</h1>
          <p className="nx-pagehdr-sub" data-testid="detail-meta">
            {meta}
          </p>
        </div>
      </header>

      <div className="grid gap-4">
        {/* The check-in answers the row holds. Finishing may have replaced
            what starting recorded; the column keeps one answer and does not
            say when it was given, so neither does this. */}
        {session.energy === null && session.soreness === null ? null : (
          <div className="flex flex-wrap gap-2" data-testid="detail-scales">
            {session.energy === null ? null : (
              <span className="nx-label tabular-nums">Energy {session.energy}/5</span>
            )}
            {session.soreness === null ? null : (
              <span className="nx-label tabular-nums">
                Soreness {session.soreness}/5
              </span>
            )}
          </div>
        )}

        {session.notes === null ? null : (
          <p className="nx-exnote" data-testid="detail-notes">
            {session.notes}
          </p>
        )}

        {/* A day deliberately shortened says so before the exercises. The
            deferred ones were never logged, so without this they would simply
            be missing and the workout would read as abandoned. Their names
            come from the frozen start context, the only record of what the
            day first asked for. */}
        {budget === null ? null : (
          <section className="grid gap-2" data-testid="detail-time-budget">
            <div className="flex">
              <span className="nx-label">
                <Icon name="clock" />
                Shortened to {budget.budgetMinutes} min
              </span>
            </div>
            <p className="nx-exnote">
              {`You asked for ${String(budget.budgetMinutes)} minutes. About ${String(budget.acceptedEstimatedMinutes)} min of work was accepted from a day estimated at ${String(budget.baseEstimatedMinutes)} min.`}
            </p>
            {deferred.length === 0 ? null : (
              <Section title="Deferred" testId="detail-deferred">
                {deferred.map((slot) => (
                  <Row
                    key={slot.id}
                    testId={`detail-deferred-${slot.id}`}
                    icon="clock"
                    title={slot.name}
                    value={`${String(slot.workingSets.length)} sets`}
                  />
                ))}
              </Section>
            )}
          </section>
        )}

        {session.exercises.length === 0 ? (
          <div className="nx-box" data-testid="detail-empty">
            <Row icon="dumbbell" title="Nothing was logged in this workout." />
          </div>
        ) : (
          <div className="grid gap-4" data-testid="detail-exercise-list">
            {session.exercises.map((exercise) => (
              <ExerciseRecord key={exercise.id} exercise={exercise} unit={unit} />
            ))}
          </div>
        )}
      </div>
    </main>
  );
}

/**
 * One exercise: its name, then one row per set with what was done and, beside
 * it, the target that set was given.
 *
 * After a swap the captured targets still belong to the exercise the plan
 * asked for. They are kept whole and shown as that exercise's plan, in their
 * own labelled part, apart from what the substitute performed: they were never
 * targets for the substitute, so nothing lays them beside its results. The
 * done sets follow in parts of their own (`SwapSets`).
 */
function ExerciseRecord({ exercise, unit }: { exercise: Exercise; unit: Unit }) {
  // A workout logged outside the plan captures every target empty and unknown.
  // There is nothing to say about those, and a row of dashes would read as a
  // target the workout failed to record.
  const snapshot = isEmptyCapture(exercise.targetSnapshot)
    ? null
    : exercise.targetSnapshot;
  const swapped = snapshot ? snapshot.exerciseId !== exercise.exerciseId : false;
  // A swap back to the plan leaves the ids equal, and its earlier sets may
  // still be another lift's, so the flag counts as well as the ids.
  const splitBySwap = swapped || exercise.substituted;

  return (
    <section data-testid={`detail-exercise-${exercise.id}`}>
      <div className="nx-box">
        <div className="nx-box-head nx-sethead">
          <div className="nx-sethead-main">
            <h2 data-testid={`detail-name-${exercise.id}`}>{exercise.name}</h2>
            {/* A substitute keeps the slot it replaced; without this line the
                workout would read as though the plan had asked for it. */}
            {exercise.substituted ? (
              <p data-testid={`detail-substituted-${exercise.id}`}>
                Substituted
                {exercise.substitutionReason ? `: ${exercise.substitutionReason}` : ""}
              </p>
            ) : null}
          </div>
          {exercise.painFlag ? (
            <span
              className="nx-label"
              data-tone="failed"
              data-testid={`detail-pain-${exercise.id}`}
              aria-label="Pain flagged"
            >
              <Icon name="info" aria-hidden="true" />
              Pain
            </span>
          ) : null}
        </div>

        {exercise.targetSnapshot ? null : (
          <p
            className="nx-box-text"
            data-testid={`detail-target-provenance-${exercise.id}`}
          >
            Historical targets unknown. This workout did not record its targets.
          </p>
        )}

        {splitBySwap ? (
          <>
            {snapshot ? (
              <div className="nx-setpart" data-testid={`detail-planned-${exercise.id}`}>
                <h3 className="nx-setpart-head">
                  <span className="nx-setpart-key">Planned</span>{" "}
                  <span data-testid={`detail-planned-name-${exercise.id}`}>
                    {/* After a swap back, the exercise in the slot is the plan's. */}
                    {swapped
                      ? (exercise.plannedExerciseName ?? "the planned exercise")
                      : exercise.name}
                  </span>
                </h3>
                <ol className="nx-setrecords">
                  {sortRows(snapshot.sets).map((goal) => (
                    <li key={rowKey(goal)} className="nx-setrecord">
                      <span className="nx-setrecord-set">{setLabel(goal)}</span>
                      <span
                        className="nx-setrecord-value tabular-nums"
                        data-testid={`detail-target-${exercise.id}-${goal.setNumber}-${goal.side}`}
                      >
                        {summarizeGoal(goal, unit)}
                      </span>
                    </li>
                  ))}
                </ol>
              </div>
            ) : null}
            <SwapSets exercise={exercise} unit={unit} />
          </>
        ) : (
          <ol className="nx-setrecords">
            {pairRows(snapshot?.sets ?? [], exercise.sets).map((row) => (
              <li key={row.key} className="nx-setrecord">
                <span className="nx-setrecord-set">{setLabel(row.label)}</span>
                <span className="nx-setrecord-pair">
                  {row.set ? (
                    <SetResult set={row.set} exercise={exercise} unit={unit} />
                  ) : (
                    <span className="nx-setrecord-value" data-state="missed">
                      Not logged
                    </span>
                  )}
                  {row.goal ? (
                    <span
                      className="nx-setrecord-goal tabular-nums"
                      data-testid={`detail-target-${exercise.id}-${row.goal.setNumber}-${row.goal.side}`}
                    >
                      <span className="nx-setpart-key">Target</span>{" "}
                      {summarizeGoal(row.goal, unit)}
                    </span>
                  ) : null}
                </span>
              </li>
            ))}
          </ol>
        )}
      </div>
      {exercise.notes === null ? null : <p className="nx-box-foot">{exercise.notes}</p>}
    </section>
  );
}

/**
 * The done sets of a slot that saw a swap, split at the latest swap's moment.
 *
 * A swap keeps the log and its set rows, so one slot's done sets can belong
 * to more than one exercise, and only their tick times say which side of the
 * swap each fell on. A set ticked at or after the moment is the exercise now
 * in the slot. A set ticked before it was done before the swap: on the
 * exercise the plan asked for, as far as the record can tell, so it is listed
 * under that name in a part of its own. The log keeps the latest swap's moment
 * only, so where the slot is back on the planned exercise an earlier set may
 * have been either lift, and nothing names one; nor does anything where the
 * plan's exercise is unknown. A swap saved before its moment was kept cannot
 * be split at all, so its sets stay one list that names no exercise.
 *
 * A done set always carries its tick time. One without it is read as before
 * the swap, and so is one ticked at the swap's very moment, as the logger
 * reads it (`tickedSinceSwap`): a doubt never credits a set to the substitute.
 *
 * Unticked rows are left out throughout: they were made for the plan when the
 * workout started, and a swap is not a miss.
 */
function SwapSets({ exercise, unit }: { exercise: Exercise; unit: Unit }) {
  const done = exercise.sets.filter((set) => set.completed);
  const moment = exercise.substituted ? (exercise.substitutedAt ?? null) : null;

  if (exercise.substituted && moment === null) {
    return (
      <div className="nx-setpart" data-testid={`detail-done-${exercise.id}`}>
        <h3 className="nx-setpart-head">
          <span className="nx-setpart-key">Sets done</span>
        </h3>
        <p className="nx-box-text">
          This swap was saved without its time, so these may include sets done before
          it.
        </p>
        <SetList sets={done} exercise={exercise} unit={unit} />
      </div>
    );
  }

  const isAfter = (set: LoggedSet): boolean =>
    moment === null ||
    (set.completedAt !== null && set.completedAt.getTime() > moment.getTime());
  const before = done.filter((set) => !isAfter(set));
  const after = done.filter(isAfter);

  const plannedId = exercise.targetSnapshot?.exerciseId ?? null;
  const replaced = plannedId !== null && plannedId !== exercise.exerciseId;

  return (
    <>
      {before.length > 0 ? (
        <div className="nx-setpart" data-testid={`detail-before-${exercise.id}`}>
          <h3 className="nx-setpart-head">
            <span className="nx-setpart-key">
              {plannedId === exercise.exerciseId
                ? "Before the swap back"
                : "Before the swap"}
            </span>
            {replaced ? (
              <>
                {" "}
                <span>{exercise.plannedExerciseName ?? "the planned exercise"}</span>
              </>
            ) : null}
          </h3>
          {replaced ? null : (
            <p className="nx-box-text">
              Which exercise these were done on was not recorded.
            </p>
          )}
          <SetList sets={before} exercise={exercise} unit={unit} />
        </div>
      ) : null}
      <div className="nx-setpart" data-testid={`detail-performed-${exercise.id}`}>
        <h3 className="nx-setpart-head">
          <span className="nx-setpart-key">Performed</span> <span>{exercise.name}</span>
        </h3>
        <SetList sets={after} exercise={exercise} unit={unit} />
      </div>
    </>
  );
}

/** Done sets in the order every list here uses, or that there were none. */
function SetList({
  sets,
  exercise,
  unit,
}: {
  sets: readonly LoggedSet[];
  exercise: Exercise;
  unit: Unit;
}) {
  if (sets.length === 0) {
    return <p className="nx-box-text">No sets logged.</p>;
  }
  return (
    <ol className="nx-setrecords">
      {sortRows(sets).map((set) => (
        <li key={set.id} className="nx-setrecord">
          <span className="nx-setrecord-set">{setLabel(set)}</span>
          <SetResult set={set} exercise={exercise} unit={unit} />
        </li>
      ))}
    </ol>
  );
}

/** What one logged set recorded, or that it was not logged. */
function SetResult({
  set,
  exercise,
  unit,
}: {
  set: LoggedSet;
  exercise: Exercise;
  unit: Unit;
}) {
  return set.completed ? (
    <span
      className="nx-setrecord-value tabular-nums"
      data-testid={`detail-set-${set.id}`}
    >
      {summarizeResult(set, exercise, unit)}
    </span>
  ) : (
    <span
      className="nx-setrecord-value"
      data-state="missed"
      data-testid={`detail-set-${set.id}`}
    >
      Not logged
    </span>
  );
}

/**
 * A done set in the words the logger uses. A lift that takes a load, done with
 * no weight in any of its load columns, says "No weight" (the logger's
 * narrower cell says "No kg" or "No lb" once the set is ticked), rather than
 * leaving the reader to notice a missing number. The logger's test is the same: the set's variant records a
 * load, the exercise is not assisted, and its equipment puts a load on it.
 */
function summarizeResult(set: LoggedSet, exercise: Exercise, unit: Unit): string {
  const summary = summarizeSetMeasurements(set, unit);
  const variant = setVariantFor({
    modality: exercise.modality,
    assisted: exercise.assisted,
  });
  const loaded =
    variant.kind !== "assisted" &&
    variant.fields.includes("load") &&
    exercise.takesLoad !== false;
  const noWeight =
    loaded &&
    set.loadKg === null &&
    set.addedLoadKg === null &&
    set.assistedLoadKg === null &&
    set.bodyweightKg === null;
  if (!noWeight) return summary;
  return summary === "—" ? "No weight" : `${summary} · No weight`;
}

type RowShape = { setNumber: number; side: Side; isWarmup: boolean };

/** "Set 2 · Left", "Warm-up": the side is part of the set's name. */
function setLabel(row: RowShape): string {
  const name = row.isWarmup ? "Warm-up" : `Set ${String(row.setNumber)}`;
  return row.side === "both" ? name : `${name} · ${SIDE_WORDS[row.side]}`;
}

const SIDE_WORDS: Record<Exclude<Side, "both">, string> = {
  left: "Left",
  right: "Right",
};

const SIDE_ORDER: Record<Side, number> = { both: 0, left: 1, right: 2 };

function rowKey(row: RowShape): string {
  return `${row.isWarmup ? "w" : "s"}-${String(row.setNumber)}-${row.side}`;
}

/** Warm-ups first, then by set number, left before right. */
function compareRows(a: RowShape, b: RowShape): number {
  return (
    Number(b.isWarmup) - Number(a.isWarmup) ||
    a.setNumber - b.setNumber ||
    SIDE_ORDER[a.side] - SIDE_ORDER[b.side]
  );
}

function sortRows<T extends RowShape>(rows: readonly T[]): T[] {
  return [...rows].sort(compareRows);
}

type PairedRow = {
  key: string;
  label: RowShape;
  goal: TargetSet | null;
  set: LoggedSet | null;
};

/**
 * Each logged set beside the target captured for the same set and side. A
 * target with no logged set still gets its row, so a planned set that never
 * happened shows as one; a logged set with no target stands alone.
 */
function pairRows(
  goals: readonly TargetSet[],
  sets: readonly LoggedSet[],
): PairedRow[] {
  const byKey = new Map<string, PairedRow>();
  const rows: PairedRow[] = [];
  for (const goal of goals) {
    const row: PairedRow = { key: rowKey(goal), label: goal, goal, set: null };
    byKey.set(row.key, row);
    rows.push(row);
  }
  for (const set of sets) {
    const row = byKey.get(rowKey(set));
    if (row !== undefined && row.set === null) {
      row.set = set;
      row.label = set;
    } else {
      rows.push({ key: set.id, label: set, goal: null, set });
    }
  }
  return rows.sort((a, b) => compareRows(a.label, b.label));
}

/**
 * Whether a captured snapshot is nothing but empty rows: every set with no value
 * and no source that knows one, as a workout logged outside the plan records.
 */
function isEmptyCapture(snapshot: Exercise["targetSnapshot"]): boolean {
  if (!snapshot || snapshot.sets.length === 0) return false;
  return snapshot.sets.every(
    (goal) =>
      Object.values(goal.values).every(
        (value) => value === null || value === undefined,
      ) && Object.values(goal.sources).every((source) => source === "unknown"),
  );
}

/**
 * A frozen target for one set, in the words every screen writes a target in
 * ("8 reps · 60 kg"), with a cardio set's speed and incline after it. A target
 * is what was asked for, not how a set felt: no word for that.
 */
function summarizeGoal(goal: TargetSet, unit: Unit) {
  const { values } = goal;
  const shown = (kg: number | null) => (kg === null ? null : fromKilograms(kg, unit));
  const amount = (form: TargetForm) =>
    formatTarget(
      {
        reps: values.reps,
        seconds: values.reps === null ? values.durationSeconds : null,
        metres:
          values.reps === null && values.durationSeconds === null
            ? values.distanceM
            : null,
        load: shown(values.loadKg),
        addedLoad: shown(values.addedLoadKg),
        assistedLoad: shown(values.assistedLoadKg),
      },
      unit,
      form,
    );
  const distance = (form: TargetForm) =>
    values.distanceM !== null &&
    (values.reps !== null || values.durationSeconds !== null)
      ? formatTarget({ metres: values.distanceM }, unit, form)
      : null;
  const extras = [
    values.speedKmh === null ? null : `${String(values.speedKmh)} km/h`,
    values.inclinePct === null ? null : `${String(values.inclinePct)}% incline`,
  ];
  const line = (form: TargetForm, join: string) =>
    [amount(form), distance(form), ...extras]
      .filter((part) => part !== null)
      .join(join) || "—";
  return <TargetText text={line("compact", " · ")} spoken={line("spoken", ", ")} />;
}
