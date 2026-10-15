"use client";

import { useRouter } from "next/navigation";
import { useId, useState } from "react";

import { Button, FieldError, NumberField } from "@/components/nx";
import { useSyncEngine } from "@/features/offline/sync-engine-provider";
import { NO_DEVICE_STORAGE_MESSAGE } from "@/features/today/use-start-today";
import {
  startWorkout,
  TimeBudgetPreflightError,
} from "@/features/workouts/start-workout";
import {
  selectTimeBudgetVariant,
  TIME_BUDGET_MAX_MINUTES,
  TIME_BUDGET_MIN_MINUTES,
  type TimeBudgetSelection,
  type TimeBudgetSlot,
} from "@/domain/workouts/time-budget-variant";
import {
  preparationMatchesPlan,
  readPreparationFacts,
} from "@/lib/workouts/workout-preparation";
import type {
  SnapshotTodayPlanPayload,
  WorkoutSnapshotPayload,
} from "@/lib/workouts/snapshot";

/**
 * "I only have 25 minutes" (PRODUCT_SPEC §14 duration chooser).
 *
 * Everything here happens on the device, including the decision: the preview is
 * a synchronous run of the same selector the server re-runs when the start
 * syncs, over the cached plan and the server's signed statement of that plan's
 * movement patterns. That is what makes the choice available in a gym with no
 * signal, and it is also why the panel refuses rather than guesses whenever the
 * evidence is missing — a shorter workout the server will not accept is worse
 * than the full one the user could have started.
 *
 * Normal Start is untouched and stays primary. Nothing here writes anything
 * until "Accept and start", and cancelling leaves the plan, the queue and the
 * cache exactly as they were.
 */

/** The plan identity a preview was made against (contract §5 stale guard). */
type PreviewedPlan = {
  ownerId: string | null;
  cycleId: string;
  workoutDayId: string;
  planRevision: number | null;
  /** The signed proof itself, which is a pure function of the plan's state. */
  preparation: string;
};

type Preview = {
  selection: TimeBudgetSelection;
  budgetMinutes: number;
  plan: PreviewedPlan;
};

export function WorkoutDurationControl({
  plan,
  exerciseNames,
}: {
  plan: SnapshotTodayPlanPayload;
  exerciseNames: WorkoutSnapshotPayload["exerciseNames"];
}) {
  const router = useRouter();
  const { engine, db, queueOwnerId } = useSyncEngine();
  const [open, setOpen] = useState(false);
  const [minutes, setMinutes] = useState<number | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);

  const panelId = useId();
  const errorId = useId();
  const hintId = useId();

  // A rest day has nothing to shorten and a completed one nothing to start.
  // Today's card already branches on both; repeated here so the control cannot
  // be mounted into a surface that forgets to.
  if (plan.isRest || plan.completedSessionId) return null;

  const proof = plan.preparation ?? null;
  const facts = proof === null ? null : readPreparationFacts(proof);
  const usable = facts !== null && preparationMatchesPlan(facts, plan);

  function identity(): PreviewedPlan {
    return {
      ownerId: queueOwnerId,
      cycleId: plan.cycleId,
      workoutDayId: plan.workoutDayId,
      planRevision: plan.planRevision ?? null,
      preparation: proof ?? "",
    };
  }

  function close(): void {
    setOpen(false);
    setPreview(null);
    setError(null);
  }

  function runPreview(): void {
    if (facts === null || proof === null) return;

    setError(null);

    if (
      minutes === null ||
      !Number.isInteger(minutes) ||
      minutes < TIME_BUDGET_MIN_MINUTES ||
      minutes > TIME_BUDGET_MAX_MINUTES
    ) {
      setPreview(null);
      setError(
        `Enter a whole number of minutes between ${String(TIME_BUDGET_MIN_MINUTES)} and ${String(TIME_BUDGET_MAX_MINUTES)}.`,
      );
      return;
    }

    const buckets = new Map(facts.slots.map((slot) => [slot.id, slot.patternBucket]));
    const laterality = new Map(
      exerciseNames.map((exercise) => [exercise.id, exercise.laterality ?? null]),
    );
    const slots: TimeBudgetSlot[] = plan.plannedExercises.map((planned) => ({
      id: planned.id,
      position: planned.position,
      groupId: planned.groupId,
      groupPosition: planned.groupPosition,
      laterality: laterality.get(planned.exerciseId) ?? null,
      sets: planned.sets,
      repMin: planned.repMin,
      repMax: planned.repMax,
      targetDurationSeconds: planned.targetDurationSeconds,
      restSeconds: planned.restSeconds,
      plannedSets: planned.plannedSets ?? null,
      // A slot the proof does not describe reads as an unknown pattern, which
      // protects it — the same direction the selector and the server take.
      patternBucket: buckets.get(planned.id) ?? null,
    }));

    setPreview({
      selection: selectTimeBudgetVariant({
        slots,
        groups: plan.groups,
        budgetMinutes: minutes,
        // Scored by the estimator the proof was issued under, so the minutes
        // shown are the minutes the start will be judged by.
        versions: {
          selector: facts.selectorVersion,
          protection: facts.protectionPolicyVersion,
          estimator: facts.durationEstimatorVersion,
        },
      }),
      budgetMinutes: minutes,
      plan: identity(),
    });
  }

  async function accept(): Promise<void> {
    if (preview === null || preview.selection.status !== "variant" || proof === null)
      return;

    if (db === null) {
      setError(NO_DEVICE_STORAGE_MESSAGE);
      return;
    }

    /**
     * The plan the preview described has to be the plan being started.
     *
     * A refresh landing while the panel was open — a new revision, a different
     * account, a proof reissued for another day — would otherwise accept a
     * partition computed against work that is no longer today's.
     */
    const now = identity();
    const previewed = preview.plan;
    if (
      now.ownerId !== previewed.ownerId ||
      now.cycleId !== previewed.cycleId ||
      now.workoutDayId !== previewed.workoutDayId ||
      now.planRevision !== previewed.planRevision ||
      now.preparation !== previewed.preparation
    ) {
      setPreview(null);
      setError("Today’s plan changed while this was open. Preview it again.");
      return;
    }

    setStarting(true);
    setError(null);

    try {
      await startWorkout(db, plan, {
        exerciseNames,
        timeBudget: {
          selection: preview.selection,
          budgetMinutes: preview.budgetMinutes,
          proof,
        },
      });
    } catch (caught) {
      setStarting(false);
      // The pre-flight rerun refused before anything was queued, so the honest
      // answer is the full workout rather than a retry of the shorter one.
      setError(
        caught instanceof TimeBudgetPreflightError
          ? caught.message
          : "This device could not start the workout. Nothing was recorded.",
      );
      return;
    }

    // The same order Start uses: the write is already durable, so the engine's
    // view is refreshed before anything claims a state and the drain is nudged
    // rather than waited on.
    await engine?.refreshState();
    void engine?.triggerDrain();

    router.push("/workout");
  }

  return (
    <div className="contents" data-testid="workout-duration">
      {/*
        The question stays on screen while its own panel is open, so the control
        that was used keeps the keyboard focus — and so the panel is a disclosure
        with something to disclose rather than a button that replaces itself.
      */}
      <Button
        size="sm"
        icon="clock"
        className="w-full"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => (open ? close() : setOpen(true))}
        data-testid="workout-duration-open"
      >
        Short on time?
      </Button>

      {!open ? null : (
        <fieldset
          id={panelId}
          className="nx-alt-panel"
          data-testid="workout-duration-panel"
        >
          <legend className="nx-alt-legend">A shorter version of today</legend>

          {proof === null ? (
            <p className="nx-alt-text" data-testid="workout-duration-unavailable">
              Refresh once online to enable a shorter version.
            </p>
          ) : !usable ? (
            <p className="nx-alt-text" data-testid="workout-duration-mismatch">
              This saved plan and its time-budget facts disagree; refresh online.
            </p>
          ) : (
            <>
              <label className="grid gap-1">
                <span className="nx-stepper-label">Minutes available</span>
                {/*
                  The range is written out rather than set as `min`/`max`: the
                  field is a text input (comma decimals on iOS keypads), so the
                  numeric attributes would constrain nothing. The selector is
                  what refuses an out-of-range budget, and this is what tells
                  the user the range before they ask it to.
                */}
                <span
                  className="text-[length:var(--nx-fs-caption)] text-nx-muted"
                  id={hintId}
                  data-testid="workout-duration-range"
                >
                  {`${String(TIME_BUDGET_MIN_MINUTES)}–${String(TIME_BUDGET_MAX_MINUTES)} minutes`}
                </span>
                <NumberField
                  value={minutes}
                  onChange={setMinutes}
                  decimal={false}
                  nullable
                  autoFocus
                  className="nx-input tabular-nums"
                  aria-describedby={`${hintId} ${errorId}`}
                  data-testid="workout-duration-minutes"
                />
              </label>
              <Button
                size="sm"
                className="justify-self-start"
                onClick={runPreview}
                data-testid="workout-duration-preview"
              >
                Preview
              </Button>
            </>
          )}

          {/*
          One live region for every outcome, so a preview computed without
          moving the focus is still announced — and so a second preview replaces
          the first rather than stacking another verdict beside it.
        */}
          <div role="status" aria-live="polite" data-testid="workout-duration-result">
            {preview === null ? null : (
              <PreviewResult
                preview={preview}
                plan={plan}
                exerciseNames={exerciseNames}
              />
            )}
          </div>

          <div id={errorId}>
            <FieldError message={error ?? undefined} testId="workout-duration-error" />
          </div>

          <div className="nx-alt-acts">
            {preview?.selection.status === "variant" ? (
              <Button
                variant="tinted"
                size="sm"
                disabled={starting}
                onClick={() => void accept()}
                data-testid="workout-duration-accept"
              >
                {starting ? "Starting…" : "Accept and start"}
              </Button>
            ) : null}
            <Button size="sm" onClick={close} data-testid="workout-duration-cancel">
              Cancel
            </Button>
          </div>
        </fieldset>
      )}
    </div>
  );
}

/**
 * What the selector decided, in the user's terms.
 *
 * Every branch says what will happen rather than only what was found: a fitting
 * budget sends the user to Start, an impossible one names the minimum the
 * protected work needs, and an unmeasurable plan names the exercises that
 * cannot be scored instead of quietly dropping them.
 */
function PreviewResult({
  preview,
  plan,
  exerciseNames,
}: {
  preview: Preview;
  plan: SnapshotTodayPlanPayload;
  exerciseNames: WorkoutSnapshotPayload["exerciseNames"];
}) {
  const { selection } = preview;
  const nameOf = (plannedId: string): string => {
    const planned = plan.plannedExercises.find((row) => row.id === plannedId);
    if (planned === undefined) return "Unnamed exercise";
    return (
      exerciseNames.find((row) => row.id === planned.exerciseId)?.name ??
      "Unnamed exercise"
    );
  };

  if (selection.status === "invalid-budget") {
    return (
      <p className="nx-alt-text" data-testid="workout-duration-invalid">
        {`Enter a whole number of minutes between ${String(TIME_BUDGET_MIN_MINUTES)} and ${String(TIME_BUDGET_MAX_MINUTES)}.`}
      </p>
    );
  }

  if (selection.status === "unmeasurable") {
    return (
      <p className="nx-alt-text" data-testid="workout-duration-unmeasurable">
        {`These exercises have no sets or targets to measure, so a shorter version cannot be chosen: ${selection.slotIds
          .map(nameOf)
          .join(", ")}. Use Start.`}
      </p>
    );
  }

  if (selection.status === "full-fits") {
    return (
      <p className="nx-alt-text" data-testid="workout-duration-fits">
        {`Everything fits in ${String(selection.estimatedMinutes)} min — use Start.`}
      </p>
    );
  }

  if (selection.status === "infeasible") {
    return (
      <p className="nx-alt-text" data-testid="workout-duration-infeasible">
        {`The protected work alone takes about ${String(selection.minimumMinutes)} min. Allow more time, or use Start.`}
      </p>
    );
  }

  const unitsById = new Map(selection.units.map((unit) => [unit.id, unit]));
  const slotsOf = (unitIds: readonly string[]): string[] =>
    unitIds.flatMap((unitId) => unitsById.get(unitId)?.slotIds ?? []);

  return (
    <div className="nx-alt-variant" data-testid="workout-duration-variant">
      <p>
        {`About ${String(selection.acceptedEstimatedMinutes)} min instead of ${String(selection.baseEstimatedMinutes)} min, for a ${String(preview.budgetMinutes)}-minute budget.`}
      </p>

      <div className="nx-box">
        <p className="nx-box-head">You would do</p>
        <ul className="nx-daylist" data-testid="workout-duration-kept">
          {slotsOf(selection.retainedUnitIds).map((slotId) => (
            <li key={slotId}>
              <span className="nx-daylist-name">{nameOf(slotId)}</span>
              <span className="nx-daylist-what tabular-nums">
                {setsAndReps(plan, slotId)}
              </span>
            </li>
          ))}
        </ul>
      </div>

      <div className="nx-box">
        <p className="nx-box-head">Left for another day</p>
        <ul className="nx-daylist" data-testid="workout-duration-deferred">
          {slotsOf(selection.deferredUnitIds).map((slotId) => (
            <li key={slotId}>
              <span className="nx-daylist-name">{nameOf(slotId)}</span>
              <span className="nx-daylist-what tabular-nums">
                {setsAndReps(plan, slotId)}
              </span>
            </li>
          ))}
        </ul>
      </div>

      {/*
        What the figure counts is the one thing a person reading it has to know,
        and what it leaves out is why it is a guide rather than a promise.
      */}
      <p className="text-nx-muted" data-testid="workout-duration-uncertainty">
        Estimates count sets, rest, warm-up sets and a short setup for each exercise.
        Getting to the gym and a busy floor are not counted.
      </p>
    </div>
  );
}

/** The plan's own prescription for one slot, as Today's list writes it. */
function setsAndReps(plan: SnapshotTodayPlanPayload, slotId: string): string {
  const planned = plan.plannedExercises.find((row) => row.id === slotId);
  if (planned === undefined) return "";

  const sets = planned.sets ?? 1;
  if (planned.repMin === null && planned.repMax === null) return `${String(sets)} sets`;
  if (planned.repMax === null || planned.repMin === planned.repMax)
    return `${String(sets)} × ${String(planned.repMin ?? planned.repMax)}`;

  return `${String(sets)} × ${String(planned.repMin)}-${String(planned.repMax)}`;
}
