"use client";

import { useState } from "react";

import { useSyncEngine } from "@/features/offline/sync-engine-provider";
import { substituteExercise } from "@/features/workouts/exercise-operations";
import {
  revertTargetFor,
  substitutionCandidatesFor,
} from "@/lib/workouts/substitution";
import type {
  SnapshotActiveSessionPayload,
  SnapshotExerciseNamePayload,
  SnapshotTodayPlanPayload,
} from "@/lib/workouts/snapshot";

/**
 * Swapping one exercise of the workout for something the user can actually do.
 *
 * The list is the shortlist the snapshot already carries, so this works with no
 * network — which is the whole point, because the moment a substitution is
 * wanted is the moment the rack is occupied, in a gym, on a phone with no
 * signal.
 *
 * **The invariant that makes this safe to do mid-exercise:** every candidate
 * shares the anchor's modality and laterality (`workout-snapshot.ts` narrows on
 * both), so `setVariantFor` and `sidesFor` return the same answers after the
 * swap as before it. The set rows do not change shape under a set someone is
 * part-way through. Widening the candidate rule without preserving that would
 * change the controls beneath a set in progress, so it is not a free change to
 * make later.
 *
 * Its own component, and not folded into the card, because it owns a filter
 * string and a selection — state the card has no business holding, and which
 * would re-render every set row on every keystroke if it did.
 */

type ExerciseLog = SnapshotActiveSessionPayload["exerciseLogs"][number];

/** Below this the list is short enough to read; above it, typing is faster. */
const FILTER_THRESHOLD = 6;

export function SubstitutePicker({
  log,
  name,
  sessionId,
  exerciseNames,
  plan,
  onDone,
}: {
  log: ExerciseLog;
  /** What is being replaced, so the heading names it rather than "this exercise". */
  name: string;
  sessionId: string;
  exerciseNames: readonly SnapshotExerciseNamePayload[];
  /** Read for the plan slot behind the log, which is what the shortlist keys on. */
  plan: SnapshotTodayPlanPayload | null;
  onDone: () => void;
}) {
  const { engine, db } = useSyncEngine();
  const [filter, setFilter] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const recordedSets = log.setLogs.filter((set) => set.completed).length;
  const candidates = substitutionCandidatesFor(exerciseNames, log, plan);
  const revertTo = revertTargetFor(exerciseNames, log, plan);
  const shown =
    filter.trim() === ""
      ? candidates
      : candidates.filter((candidate) =>
          candidate.name.toLowerCase().includes(filter.trim().toLowerCase()),
        );

  async function choose(exerciseId: string): Promise<void> {
    if (db === null || busy) return;

    setBusy(true);
    setError(null);

    try {
      await substituteExercise(db, {
        sessionId,
        exerciseLogId: log.id,
        exerciseId,
        /*
         * Always named, empty included — which is the opposite of the rule the
         * pain note follows, deliberately.
         *
         * An absent field leaves the column alone, and for a durable annotation
         * that is right. A reason belongs to ONE swap: substituting with "rack
         * was taken" and then substituting again without a reason would leave
         * that sentence displayed under a third exercise it was never about.
         * `shortNote` admits the empty string and every reader treats it as
         * absent by truthiness, so "" is how this payload says "no reason this
         * time" without a change to the operation contract.
         */
        reason: reason.trim(),
      });
    } catch {
      setError("This device could not store that. The exercise is unchanged.");
      setBusy(false);
      return;
    }

    await engine?.refreshState();
    setBusy(false);
    void engine?.triggerDrain();

    onDone();
  }

  return (
    <div
      className="flex flex-col gap-2 rounded-lg border border-[var(--color-border-subtle)] p-3"
      data-testid={`substitute-picker-${log.id}`}
    >
      <p className="text-sm font-medium">Instead of {name}:</p>

      {/*
        Said before the swap, not after, because the swap is what causes it.
        The log keeps its set rows while its exercise changes, and previous
        performance is attributed by the log's exercise — so sets already
        recorded here start counting for whatever is chosen, and prefill the
        NEXT session of it. PRODUCT_SPEC §17 says history is never silently
        modified; this is the user's own act, so the fix is to say so rather
        than to prevent it.
      */}
      {recordedSets === 0 ? null : (
        <p
          className="text-sm text-[var(--color-ink-muted)]"
          data-testid={`substitute-history-${log.id}`}
        >
          {recordedSets === 1
            ? "1 set already recorded here will count for whatever you pick."
            : `${String(recordedSets)} sets already recorded here will count for whatever you pick.`}
        </p>
      )}

      {/*
        Offered first and outside the shortlist, because putting back what the
        plan asked for is a different act from choosing a substitute — and the
        original is never in its own shortlist, so without this the swap was
        one-way.
      */}
      {revertTo === null ? null : (
        <button
          type="button"
          disabled={busy}
          data-testid={`substitute-revert-${log.id}`}
          className="min-h-11 w-full rounded-lg border border-[var(--color-accent)] px-3 text-left text-sm disabled:opacity-60"
          onClick={() => void choose(revertTo.id)}
        >
          Back to {revertTo.name}
        </button>
      )}

      {candidates.length === 0 ? (
        /*
          Said plainly rather than drawn as an empty box. Offline the shortlist
          is whatever the last refresh carried, so "none" is a real answer here
          and not an error — a snapshot cached before this feature existed has no
          candidates at all until one online refresh.
        */
        <p
          className="text-sm text-[var(--color-ink-muted)]"
          data-testid={`substitute-none-${log.id}`}
        >
          No other substitutes for this exercise are stored on this device.
        </p>
      ) : (
        <>
          {candidates.length > FILTER_THRESHOLD ? (
            <input
              type="text"
              inputMode="search"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              placeholder="Filter"
              aria-label="Filter substitutes"
              data-testid={`substitute-filter-${log.id}`}
              className="min-h-11 rounded-lg border border-[var(--color-border-subtle)] px-3 text-sm"
            />
          ) : null}

          <input
            type="text"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder="Why? (optional)"
            aria-label="Reason for substituting"
            data-testid={`substitute-reason-${log.id}`}
            className="min-h-11 rounded-lg border border-[var(--color-border-subtle)] px-3 text-sm"
          />

          <ul className="flex flex-col gap-1">
            {shown.map((candidate) => (
              <li key={candidate.id}>
                <button
                  type="button"
                  disabled={busy}
                  data-testid={`substitute-with-${candidate.id}`}
                  className="min-h-11 w-full rounded-lg border border-[var(--color-border-subtle)] px-3 text-left text-sm disabled:opacity-60"
                  onClick={() => void choose(candidate.id)}
                >
                  {candidate.name}
                </button>
              </li>
            ))}
          </ul>

          {shown.length === 0 ? (
            <p className="text-sm text-[var(--color-ink-muted)]">
              Nothing stored here matches that.
            </p>
          ) : null}
        </>
      )}

      <button
        type="button"
        data-testid={`substitute-cancel-${log.id}`}
        className="min-h-11 self-start px-1 text-sm underline"
        onClick={onDone}
      >
        Cancel
      </button>

      {error ? (
        <p
          className="text-sm text-[var(--color-danger)]"
          data-testid={`substitute-error-${log.id}`}
        >
          {error}
        </p>
      ) : null}
    </div>
  );
}
