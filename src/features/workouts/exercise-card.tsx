"use client";

import { useState } from "react";

import { useSyncEngine } from "@/features/offline/sync-engine-provider";
import { SetRow, type StoppedWork } from "@/features/workouts/set-row";
import { flagPain } from "@/features/workouts/exercise-operations";
import { SubstitutePicker } from "@/features/workouts/substitute-picker";
import { addSet } from "@/features/workouts/set-operations";
import {
  formatLoad,
  loadFromText,
  type EntryUnit,
  type UnitSystem,
} from "@/lib/workouts/load-units";
import { setVariantFor, sidesFor } from "@/lib/workouts/modality";
import type { EffortScale } from "@/lib/workouts/set-entry";
import type { PendingOp } from "@/lib/offline/db";
import type {
  SnapshotActiveSessionPayload,
  SnapshotExerciseNamePayload,
  SnapshotTodayPlanPayload,
} from "@/lib/workouts/snapshot";

/**
 * One exercise in the workout: what it is, what happened last time, its sets.
 *
 * The plan row behind a set is what carries both the targets and the previous
 * performance the snapshot embedded (§2), so it is resolved once here and
 * handed down rather than looked up per row.
 */

type ExerciseLog = SnapshotActiveSessionPayload["exerciseLogs"][number];
type PlannedExercise = SnapshotTodayPlanPayload["plannedExercises"][number];

/**
 * The operation schema's own cap on a session's set rows per exercise.
 *
 * Counted in ROWS, not sets: a unilateral exercise spends two on every one, and
 * going over does not degrade — `add_set` fails to parse and nothing is added.
 */
const MAX_SETS_PER_EXERCISE = 40;

export function ExerciseCard({
  log,
  planned,
  name,
  modality,
  laterality,
  partnerLabel,
  cue,
  sessionId,
  exerciseNames,
  plan,
  ops,
  unitSystem,
  unit,
  effortScale,
  timingSetId,
  stoppedWork,
  onStartWork,
  onStopWork,
}: {
  log: ExerciseLog;
  planned: PlannedExercise | null;
  name: string;
  /** Picks which controls every set row in this card shows (`modality.ts`). */
  modality: string;
  /** Decides whether an added set is one row or a left/right pair. */
  laterality: string | null;
  /** `A1`, `A2` … when this exercise is a partner in a superset or circuit. */
  partnerLabel: string | null;
  /** The nudge to the next partner, shown only right after a set was completed. */
  cue: string | null;
  sessionId: string;
  /** The snapshot's name list, which also carries this exercise's substitutes. */
  exerciseNames: readonly SnapshotExerciseNamePayload[];
  /** Today's plan, read for the slot a substituted log still belongs to. */
  plan: SnapshotTodayPlanPayload | null;
  ops: PendingOp[];
  unitSystem: UnitSystem;
  unit: EntryUnit;
  effortScale: EffortScale;
  /** The set the work timer is running for, anywhere in the workout. */
  timingSetId: string | null;
  /** The duration the last Stop produced, for whichever set it was timing. */
  stoppedWork: StoppedWork | null;
  onStartWork: (setId: string) => void;
  onStopWork: () => void;
}) {
  const { engine, db } = useSyncEngine();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [substituting, setSubstituting] = useState(false);

  const sets = [...log.setLogs].sort((a, b) => a.setNumber - b.setNumber);
  const previous = planned?.previousPerformance ?? null;

  /**
   * Resolved once per card rather than per row: every set of one exercise poses
   * the same measurements, and deciding it in the row would let two rows of the
   * same exercise disagree about what was being recorded.
   */
  const variant = setVariantFor({
    modality,
    targetAssistedLoadKg: planned?.targetAssistedLoadKg,
  });
  const sides = sidesFor(laterality);

  async function add(): Promise<void> {
    if (db === null || busy) return;

    setBusy(true);
    setError(null);

    try {
      await addSet(db, {
        sessionId,
        exerciseLogId: log.id,
        // One past the highest, so an added set follows the ones already there
        // even after an earlier one was removed.
        setNumber: Math.max(0, ...sets.map((set) => set.setNumber)) + 1,
        sides,
      });
    } catch {
      // Said out loud rather than swallowed: the tap did nothing, and a button
      // that silently fails is how a user comes to distrust the whole screen.
      setError("This device could not store that set. Nothing was added.");
      setBusy(false);
      return;
    }

    await engine?.refreshState();
    setBusy(false);

    void engine?.triggerDrain();
  }

  /**
   * Flags — or clears — pain on this exercise.
   *
   * Reads `log.painFlag` off the PROJECTED session rather than holding the
   * answer in component state, so the flag survives a refresh mid-workout and
   * so a tap whose durable write failed does not leave the screen claiming
   * something was recorded. PRODUCT_SPEC §17 makes this a value progression
   * reads, which is exactly the kind of thing that must not be only on screen.
   */
  async function togglePain(): Promise<void> {
    if (db === null || busy) return;

    setBusy(true);
    setError(null);

    try {
      await flagPain(db, {
        sessionId,
        exerciseLogId: log.id,
        painFlag: !log.painFlag,
      });
    } catch {
      setError("This device could not store that. The flag is unchanged.");
      setBusy(false);
      return;
    }

    await engine?.refreshState();
    setBusy(false);

    void engine?.triggerDrain();
  }

  return (
    <li
      className="flex flex-col gap-3 rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-4 py-3"
      data-testid={`exercise-${log.id}`}
    >
      <div>
        {/*
          The name carries its own testid because the picker renders inside this
          same card: a test asserting on the card's whole text is satisfied by a
          candidate BUTTON's label, so it would pass without the name ever
          changing. Assert on the name, not on the card.
        */}
        <p className="font-medium" data-testid={`exercise-name-${log.id}`}>
          {partnerLabel === null ? null : (
            <span
              className="mr-2 rounded bg-[var(--color-accent)] px-1.5 py-0.5 text-xs text-[var(--color-accent-ink)]"
              data-testid={`partner-${log.id}`}
            >
              {partnerLabel}
            </span>
          )}
          {name}
        </p>
        {previous ? (
          <p
            className="mt-1 text-sm text-[var(--color-ink-muted)]"
            data-testid={`previous-${log.id}`}
          >
            Last time: {summarize(previous, unit)}
          </p>
        ) : null}

        {/*
          Sits with the exercise's identity rather than beside its button,
          because it is a fact about the exercise and not about the control.

          PRODUCT_SPEC §17: pain blocks progression, and nothing here diagnoses
          anything or suggests working through it.

          The wording says SLOT, not exercise, once something has been
          substituted, and that is a correctness point rather than a nicety.
          Neither the projection nor the server clears `painFlag` on a
          substitution, so pain flagged doing back squats is still flagged after
          swapping to a leg press — and "this exercise will not be progressed"
          would then be a claim about an exercise nobody has performed. The flag
          is deliberately kept, because substituting is often the remedy FOR the
          pain and staying conservative in that slot is the safe reading; what
          changes is only what the card claims about it.
        */}
        {log.painFlag ? (
          <p
            className="mt-1 text-sm font-medium text-[var(--color-danger)]"
            data-testid={`pain-flagged-${log.id}`}
          >
            {log.substituted
              ? "Pain flagged earlier in this slot — it will not be progressed."
              : "Pain flagged — this exercise will not be progressed."}
          </p>
        ) : null}

        {/*
          Said on the card because the name above it is now not what the plan
          asked for, and a workout that silently renamed a row would leave the
          user unable to tell a substitution from a mistake. The targets and the
          rest come from the ORIGINAL plan row either way — that is what the
          projection preserves.
        */}
        {log.substituted ? (
          <p
            className="mt-1 text-sm text-[var(--color-ink-muted)]"
            data-testid={`substituted-${log.id}`}
          >
            Substituted
            {log.substitutionReason ? ` — ${log.substitutionReason}` : null}
          </p>
        ) : null}

        {/*
          Announced, because it is an instruction arriving at a moment the user
          may not be looking at this card — they have just tapped Complete and
          their eyes are as likely to be on the bar.
        */}
        {cue === null ? null : (
          <p
            className="mt-1 text-sm font-medium text-[var(--color-accent)]"
            aria-live="polite"
            data-testid={`cue-${log.id}`}
          >
            {cue}
          </p>
        )}
      </div>

      <ol className="flex flex-col gap-2">
        {sets.map((set) => (
          <SetRow
            key={set.id}
            set={set}
            planned={planned}
            variant={variant}
            sessionId={sessionId}
            ops={ops}
            unitSystem={unitSystem}
            unit={unit}
            effortScale={effortScale}
            timing={timingSetId === set.id}
            // Handed down only to the row it names, so a row cannot seed its
            // duration from a stop that timed one of its siblings.
            stoppedWork={stoppedWork?.setId === set.id ? stoppedWork : null}
            onStartWork={() => onStartWork(set.id)}
            onStopWork={onStopWork}
            // The last set standing is not removable: an exercise with nothing
            // to tap reads as a bug rather than as a choice. A unilateral
            // exercise counts its pair as one set, so removing down to a lone
            // left row is not a state the card offers either.
            canRemove={sets.length > sides.length}
          />
        ))}
      </ol>

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          data-testid={`add-set-${log.id}`}
          disabled={busy || sets.length + sides.length > MAX_SETS_PER_EXERCISE}
          className="min-h-11 rounded-lg border border-[var(--color-border-subtle)] px-4 text-sm disabled:opacity-60"
          onClick={() => void add()}
        >
          Add set
        </button>

        <button
          type="button"
          data-testid={`pain-${log.id}`}
          aria-pressed={log.painFlag}
          disabled={busy}
          className="min-h-11 rounded-lg border border-[var(--color-border-subtle)] px-4 text-sm disabled:opacity-60 aria-pressed:border-[var(--color-danger)] aria-pressed:text-[var(--color-danger)]"
          onClick={() => void togglePain()}
        >
          {log.painFlag ? "Clear pain flag" : "Flag pain"}
        </button>

        <button
          type="button"
          data-testid={`substitute-${log.id}`}
          aria-expanded={substituting}
          disabled={busy}
          className="min-h-11 rounded-lg border border-[var(--color-border-subtle)] px-4 text-sm disabled:opacity-60"
          onClick={() => setSubstituting(!substituting)}
        >
          Substitute
        </button>
      </div>

      {substituting ? (
        <SubstitutePicker
          log={log}
          name={name}
          sessionId={sessionId}
          exerciseNames={exerciseNames}
          plan={plan}
          onDone={() => setSubstituting(false)}
        />
      ) : null}

      {error ? (
        <p
          className="text-sm text-[var(--color-danger)]"
          data-testid={`card-error-${log.id}`}
        >
          {error}
        </p>
      ) : null}
    </li>
  );
}

/**
 * What was performed last time, in one line and in the user's current unit.
 *
 * Warm-ups are left out for the same reason the prefill skips them: they are
 * not what this session should be compared against.
 */
function summarize(
  previous: NonNullable<PlannedExercise["previousPerformance"]>,
  unit: EntryUnit,
): string {
  const working = previous.sets.filter((set) => !set.isWarmup);
  if (working.length === 0) return "no working sets recorded";

  /**
   * Described by what the set actually recorded rather than by weight×reps,
   * which PRODUCT_SPEC §9 is explicit is never to be assumed: a plank
   * summarised as "— × —" tells the user nothing about a set they held for a
   * minute, and this line is the only history the logger shows them.
   */
  return working
    .map((set) => {
      const parts: string[] = [];
      const load = loadFromText(set.loadKg, unit);
      const added = loadFromText(set.addedLoadKg, unit);
      const assisted = loadFromText(set.assistedLoadKg, unit);

      if (set.reps !== null) parts.push(`${set.reps} reps`);
      if (load !== null) parts.push(`${formatLoad(load)} ${unit}`);
      if (added !== null) parts.push(`+${formatLoad(added)} ${unit}`);
      if (assisted !== null) parts.push(`−${formatLoad(assisted)} ${unit}`);
      if (set.durationSeconds !== null) parts.push(`${set.durationSeconds}s`);
      if (set.distanceM !== null) parts.push(`${set.distanceM} m`);
      if (set.speedKmh !== null) parts.push(`${set.speedKmh} km/h`);
      if (set.inclinePct !== null) parts.push(`${set.inclinePct}%`);

      const summary = parts.length === 0 ? "—" : parts.join(" · ");
      return set.side === "both" ? summary : `${set.side[0]?.toUpperCase()} ${summary}`;
    })
    .join(", ");
}
