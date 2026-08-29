"use client";

import { useState } from "react";

import { useSyncEngine } from "@/features/offline/sync-engine-provider";
import { SetRow } from "@/features/workouts/set-row";
import { addSet } from "@/features/workouts/set-operations";
import {
  formatLoad,
  loadFromText,
  type EntryUnit,
  type UnitSystem,
} from "@/lib/workouts/load-units";
import type { EffortScale } from "@/lib/workouts/set-entry";
import type { PendingOp } from "@/lib/offline/db";
import type {
  SnapshotActiveSessionPayload,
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

/** DATA_MODEL.md caps a session's set rows per exercise. */
const MAX_SETS_PER_EXERCISE = 40;

export function ExerciseCard({
  log,
  planned,
  name,
  sessionId,
  ops,
  unitSystem,
  unit,
  effortScale,
}: {
  log: ExerciseLog;
  planned: PlannedExercise | null;
  name: string;
  sessionId: string;
  ops: PendingOp[];
  unitSystem: UnitSystem;
  unit: EntryUnit;
  effortScale: EffortScale;
}) {
  const { engine, db } = useSyncEngine();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const sets = [...log.setLogs].sort((a, b) => a.setNumber - b.setNumber);
  const previous = planned?.previousPerformance ?? null;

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

  return (
    <li
      className="flex flex-col gap-3 rounded-xl border border-[var(--color-border-subtle)] bg-[var(--color-surface-raised)] px-4 py-3"
      data-testid={`exercise-${log.id}`}
    >
      <div>
        <p className="font-medium">{name}</p>
        {previous ? (
          <p
            className="mt-1 text-sm text-[var(--color-ink-muted)]"
            data-testid={`previous-${log.id}`}
          >
            Last time: {summarize(previous, unit)}
          </p>
        ) : null}
      </div>

      <ol className="flex flex-col gap-2">
        {sets.map((set) => (
          <SetRow
            key={set.id}
            set={set}
            planned={planned}
            sessionId={sessionId}
            ops={ops}
            unitSystem={unitSystem}
            unit={unit}
            effortScale={effortScale}
            // The last set standing is not removable: an exercise with nothing
            // to tap reads as a bug rather than as a choice.
            canRemove={sets.length > 1}
          />
        ))}
      </ol>

      <button
        type="button"
        data-testid={`add-set-${log.id}`}
        disabled={busy || sets.length >= MAX_SETS_PER_EXERCISE}
        className="min-h-11 rounded-lg border border-[var(--color-border-subtle)] px-4 text-sm disabled:opacity-60"
        onClick={() => void add()}
      >
        Add set
      </button>

      {error ? (
        <p
          className="text-sm text-[var(--color-danger)]"
          data-testid={`add-set-error-${log.id}`}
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

  return working
    .map((set) => {
      const load = loadFromText(set.loadKg, unit);
      const reps = set.reps === null ? "—" : String(set.reps);
      return load === null ? reps : `${reps} × ${formatLoad(load)} ${unit}`;
    })
    .join(", ");
}
