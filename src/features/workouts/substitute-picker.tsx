"use client";

import { useState } from "react";

import { Button, Row, SearchField, Section, TextField } from "@/components/nx";
import { substituteExercise } from "@/features/workouts/exercise-operations";
import type { OfflineDb } from "@/lib/offline/db";
import type { SyncEngine } from "@/lib/offline/sync-engine";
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
 * shares the anchor's modality, laterality and assisted flag
 * (`workout-snapshot.ts` narrows on all three), so `setVariantFor` and
 * `sidesFor` return the same answers after the swap as before it. The set rows do not change shape under a set someone is
 * part-way through. Widening the candidate rule without preserving that would
 * change the controls beneath a set in progress, so it is not a free change to
 * make later.
 *
 * Rendered as a search sheet. The sheet host mounts in the layout, not in the
 * screen's tree, so the engine and the store arrive as props from the card that
 * opened it.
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
  engine,
  db,
  onDone,
}: {
  log: ExerciseLog;
  /** What is being replaced, so the heading names it rather than "this exercise". */
  name: string;
  sessionId: string;
  exerciseNames: readonly SnapshotExerciseNamePayload[];
  /** Read for the plan slot behind the log, which is what the shortlist keys on. */
  plan: SnapshotTodayPlanPayload | null;
  engine: SyncEngine | null;
  db: OfflineDb | null;
  onDone: () => void;
}) {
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
    <div className="grid gap-3" data-testid={`substitute-picker-${log.id}`}>
      <h3>Instead of {name}</h3>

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
          className="text-[length:var(--nx-fs-secondary)] leading-snug text-nx-muted"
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
        <div>
          <Button
            variant="tinted"
            icon="reset"
            className="w-full"
            disabled={busy}
            data-testid={`substitute-revert-${log.id}`}
            onClick={() => void choose(revertTo.id)}
          >
            Back to {revertTo.name}
          </Button>
        </div>
      )}

      {candidates.length === 0 ? (
        /*
          Said plainly rather than drawn as an empty box. Offline the shortlist
          is whatever the last refresh carried, so "none" is a real answer here
          and not an error — a snapshot cached before this feature existed has no
          candidates at all until one online refresh.
        */
        <p
          className="text-[length:var(--nx-fs-secondary)] leading-snug text-nx-muted"
          data-testid={`substitute-none-${log.id}`}
        >
          No other substitutes for this exercise are stored on this device.
        </p>
      ) : (
        <>
          {candidates.length > FILTER_THRESHOLD ? (
            <div>
              <SearchField
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
                onClear={() => setFilter("")}
                placeholder="Filter"
                aria-label="Filter substitutes"
                data-testid={`substitute-filter-${log.id}`}
              />
            </div>
          ) : null}

          <div>
            <TextField
              type="text"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder="Why? (optional)"
              aria-label="Reason for substituting"
              data-testid={`substitute-reason-${log.id}`}
            />
          </div>

          <Section>
            {shown.map((candidate) => (
              <Row
                key={candidate.id}
                icon="shuffle"
                title={candidate.name}
                accessory="chevron"
                onClick={() => void choose(candidate.id)}
                testId={`substitute-with-${candidate.id}`}
              />
            ))}
          </Section>

          {shown.length === 0 ? (
            <p className="text-[length:var(--nx-fs-secondary)] leading-snug text-nx-muted">
              Nothing stored here matches that.
            </p>
          ) : null}
        </>
      )}

      {error ? (
        <p className="nx-field-error" data-testid={`substitute-error-${log.id}`}>
          {error}
        </p>
      ) : null}

      <div>
        <Button
          variant="ghost"
          className="w-full"
          data-testid={`substitute-cancel-${log.id}`}
          onClick={onDone}
        >
          Cancel
        </Button>
      </div>
    </div>
  );
}
