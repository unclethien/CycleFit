import Link from "next/link";

import { Icon } from "@/components/icon";
import { Row, Section } from "@/components/nx";
import {
  deferredSlotIdsOf,
  timeBudgetOf,
} from "@/domain/workouts/session-start-context";
import { entryUnitFor } from "@/lib/workouts/load-units";
import {
  formatSessionDate,
  formatSessionDuration,
  formatSessionTime,
  statusLabel,
} from "@/lib/workouts/session-display";
import { summarizeSet } from "@/lib/workouts/set-summary";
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
type TargetSet = NonNullable<Exercise["targetSnapshot"]>["sets"][number];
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
  const completedSets = session.exercises.reduce(
    (total, exercise) => total + exercise.sets.filter((set) => set.completed).length,
    0,
  );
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

/** One exercise: its name over what it was asked for and what was done. */
function ExerciseRecord({ exercise, unit }: { exercise: Exercise; unit: Unit }) {
  // A workout logged outside the plan captures every target empty and unknown.
  // There is nothing to say about those, and a row of dashes would read as a
  // target the workout failed to record.
  const snapshot = isEmptyCapture(exercise.targetSnapshot)
    ? null
    : exercise.targetSnapshot;
  const provenance = snapshot
    ? snapshot.exerciseId !== exercise.exerciseId
      ? "These targets were set for the exercise you swapped out, so this one is not counted against them."
      : "Targets as set when the workout started. What you did is shown beside them."
    : exercise.targetSnapshot
      ? null
      : "Historical targets unknown. This workout did not record its targets.";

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

        {provenance === null ? null : (
          <p
            className="nx-box-text"
            data-testid={`detail-target-provenance-${exercise.id}`}
          >
            {provenance}
          </p>
        )}

        {snapshot?.sets.map((target) => (
          <Row
            key={`target-${target.setNumber}-${target.side}`}
            className="nx-settarget"
            testId={`detail-target-${exercise.id}-${target.setNumber}-${target.side}`}
            title={`Target ${target.isWarmup ? "warm-up" : `set ${target.setNumber}`}`}
            subtitle={sourcesOf(target)}
            value={
              <span className="tabular-nums">{summarizeTarget(target, unit)}</span>
            }
          />
        ))}

        {/* The two sides of a unilateral set share its number; the side is in
            the summary, which is where `summarizeSet` writes it. */}
        {exercise.sets.map((set) => (
          <Row
            key={set.id}
            testId={`detail-set-${set.id}`}
            title={set.isWarmup ? "Warm-up" : `Set ${String(set.setNumber)}`}
            value={
              set.completed ? (
                <span className="tabular-nums">{summarizeSet(set, unit)}</span>
              ) : (
                <span data-state="missed">not logged</span>
              )
            }
          />
        ))}
      </div>
      {exercise.notes === null ? null : <p className="nx-box-foot">{exercise.notes}</p>}
    </section>
  );
}

/**
 * Whether a captured snapshot is nothing but empty rows: every set with no value
 * and no source that knows one, as a workout logged outside the plan records.
 */
function isEmptyCapture(snapshot: Exercise["targetSnapshot"]): boolean {
  if (!snapshot || snapshot.sets.length === 0) return false;
  return snapshot.sets.every(
    (target) =>
      Object.values(target.values).every(
        (value) => value === null || value === undefined,
      ) && Object.values(target.sources).every((source) => source === "unknown"),
  );
}

/**
 * Where each shown target value came from, once each; unknown ones are left
 * out. The effort sources are skipped: the effort target is not shown here, so
 * naming where it came from would credit a value nobody sees.
 */
function sourcesOf(target: TargetSet): string {
  const { rir: _rir, rpe: _rpe, ...shown } = target.sources;
  const known = new Set(Object.values(shown).filter((source) => source !== "unknown"));
  return [...known].join(" · ") || "Unknown values";
}

/** A frozen target in the same words a performed set is summarised in. */
function summarizeTarget(target: TargetSet, unit: Unit): string {
  const values = target.values;
  return summarizeSet(
    {
      ...values,
      side: target.side,
      isWarmup: target.isWarmup,
      bodyweightKg: null,
      loadKg: values.loadKg?.toString() ?? null,
      addedLoadKg: values.addedLoadKg?.toString() ?? null,
      assistedLoadKg: values.assistedLoadKg?.toString() ?? null,
      distanceM: values.distanceM?.toString() ?? null,
      speedKmh: values.speedKmh?.toString() ?? null,
      inclinePct: values.inclinePct?.toString() ?? null,
      // A target is what was asked for, not how a set felt: no word for it.
      rir: null,
      rpe: null,
      effortScale: null,
    },
    unit,
  );
}
