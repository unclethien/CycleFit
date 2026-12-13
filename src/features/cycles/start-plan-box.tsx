"use client";

import { Icon } from "@/components/icon";
import { Button, FieldError } from "@/components/nx";
import {
  describePlanProblem,
  type PlanProblem,
} from "@/domain/workouts/planned-targets";

/**
 * What stopped a start, as the screen reads it: the plan's own problem, a
 * failed save, a refused activation, or a plan that moved while it was stored.
 * Shown beside whichever Start the person pressed, so the answer is where they
 * are looking.
 */
export type StartErrors = {
  daysError: string | undefined;
  saveError: string | undefined;
  activateError: string | undefined;
  staleStart: boolean;
  /**
   * Every row or cause that stopped the last save or start, whether the editor
   * found it before sending or the server named it in a refusal.
   */
  problems: PlanProblem[];
};

/**
 * What has to change before the plan can start, one line per problem. A line
 * that points at a row takes the person to it; one with no row says what to
 * do instead.
 */
function PlanProblemList({
  problems,
  onShowProblem,
}: {
  problems: PlanProblem[];
  onShowProblem: (problem: PlanProblem) => void;
}) {
  if (problems.length === 0) return null;
  return (
    <div className="nx-plan-problems" role="alert" data-testid="plan-problems">
      <p className="nx-field-error">
        {problems.length === 1
          ? "This plan cannot start until this is fixed:"
          : `This plan cannot start until these ${String(problems.length)} things are fixed:`}
      </p>
      <ul>
        {problems.map((problem, index) => (
          <li
            key={`${String(problem.dayIndex)}-${problem.plannedExerciseId ?? ""}-${String(index)}`}
          >
            {problem.dayIndex === null ? (
              <span data-testid={`plan-problem-${String(index)}`}>
                {describePlanProblem(problem)}
              </span>
            ) : (
              <button
                type="button"
                className="nx-plan-problem"
                data-testid={`plan-problem-${String(index)}`}
                onClick={() => onShowProblem(problem)}
              >
                {describePlanProblem(problem)}
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

function StartErrorLines({
  daysError,
  saveError,
  activateError,
  staleStart,
  problems,
  onShowProblem,
}: StartErrors & { onShowProblem: (problem: PlanProblem) => void }) {
  // A refusal's own message names the first of its problems; the list says it all.
  const listed = problems.length > 0;
  return (
    <>
      <FieldError message={daysError} testId="days-error" />

      <PlanProblemList problems={problems} onShowProblem={onShowProblem} />

      <FieldError message={listed ? undefined : saveError} testId="save-error" />

      <FieldError
        message={listed ? undefined : activateError}
        testId="activate-error"
      />

      <FieldError
        message={
          staleStart
            ? "The plan changed while it was being saved, so it was not started. Your changes are saved on screen. Start it again to begin this version."
            : undefined
        }
        testId="start-stale-edits"
      />
    </>
  );
}

/**
 * Start at the head of a draft, for a plan that is long to scroll. It is the
 * foot box's own Start: the same handler, the same busy and starting states,
 * and the errors land here when this is the one that was pressed.
 */
export function StartPlanBar({
  errors,
  formInvalid,
  busy,
  starting,
  onStart,
  onShowProblem,
}: {
  errors: StartErrors;
  onShowProblem: (problem: PlanProblem) => void;
  /** The form refused to save, with the reason on a field further down. */
  formInvalid: boolean;
  busy: boolean;
  starting: boolean;
  onStart: () => void;
}) {
  const hasMessage =
    errors.daysError !== undefined ||
    errors.saveError !== undefined ||
    errors.activateError !== undefined ||
    errors.staleStart ||
    errors.problems.length > 0;

  return (
    <section
      className="nx-box nx-startbar"
      aria-label="Start this plan from the top"
      data-testid="start-plan-bar"
    >
      <p className="nx-startbar-text">
        Starting saves what is on screen and makes this the plan Today follows.
      </p>
      <Button
        variant="tinted"
        icon="play"
        size="sm"
        disabled={busy}
        onClick={onStart}
        data-testid="activate-cycle-top"
      >
        {starting ? "Starting…" : "Start this plan"}
      </Button>
      <StartErrorLines {...errors} onShowProblem={onShowProblem} />
      {formInvalid && !hasMessage ? (
        <FieldError
          message="Some fields need fixing before this plan can start. They are marked below."
          testId="start-top-invalid"
        />
      ) : null}
    </section>
  );
}

/**
 * The merge box at the foot of a draft: what starting does, then the one thing
 * to do next (DESIGN_SYSTEM §6). Starting is what the draft is for and saving is
 * how it waits; starting saves first, so the secondary action is never a
 * prerequisite.
 */
export function StartPlanBox({
  unsaved,
  saved,
  hasFormErrors,
  daysError,
  saveError,
  activateError,
  staleStart,
  problems,
  busy,
  starting,
  saving,
  onStart,
  onShowProblem,
  children,
}: {
  unsaved: boolean;
  /** Whether the draft has been stored at least once. */
  saved: boolean;
  hasFormErrors: boolean;
  daysError: string | undefined;
  saveError: string | undefined;
  activateError: string | undefined;
  staleStart: boolean;
  problems: PlanProblem[];
  busy: boolean;
  starting: boolean;
  saving: boolean;
  onStart: () => void;
  onShowProblem: (problem: PlanProblem) => void;
  /** The actions only a stored draft offers, after the two main ones. */
  children?: React.ReactNode;
}) {
  return (
    <section className="nx-box nx-merge" data-rail aria-label="Start this plan">
      <div
        className="nx-merge-status"
        data-state={
          hasFormErrors ||
          saveError !== undefined ||
          activateError !== undefined ||
          problems.length > 0
            ? "error"
            : undefined
        }
      >
        <span className="nx-merge-icon" aria-hidden="true">
          <Icon name="play" />
        </span>
        <div>
          <h2 className="nx-merge-title">
            {unsaved
              ? "Unsaved changes"
              : !saved
                ? "Not saved yet"
                : "Saved as a draft"}
          </h2>
          <p className="nx-merge-text">
            Starting saves what is on screen and makes this the plan Today follows.
          </p>
        </div>
      </div>

      <div className="nx-merge-acts">
        <StartErrorLines
          daysError={daysError}
          saveError={saveError}
          activateError={activateError}
          staleStart={staleStart}
          problems={problems}
          onShowProblem={onShowProblem}
        />

        <Button
          variant="primary"
          icon="play"
          className="nx-go"
          disabled={busy}
          onClick={onStart}
          data-testid="activate-cycle"
        >
          {starting ? "Starting…" : "Start this plan"}
        </Button>

        <Button
          type="submit"
          variant="tinted"
          icon="check"
          className="nx-go"
          disabled={busy}
          data-testid="save-cycle"
        >
          {saving ? "Saving…" : "Save draft"}
        </Button>

        {children}
      </div>
    </section>
  );
}

/** What a stored draft offers beyond starting it: the standard plan, and discarding. */
export function StoredDraftActions({
  offerStandardPlan,
  standardPlanError,
  standardPlanPending,
  busy,
  rejecting,
  onUseStandardPlan,
  onDiscard,
}: {
  /** Only a model's plan has a deterministic alternative to fall back to: the engine's own draft already is one. */
  offerStandardPlan: boolean;
  standardPlanError: string | undefined;
  standardPlanPending: boolean;
  busy: boolean;
  /** A draft proposed from a cycle review: discarding it is rejecting it. */
  rejecting: boolean;
  onUseStandardPlan: () => void;
  onDiscard: () => void;
}) {
  return (
    <>
      {offerStandardPlan ? (
        <>
          <FieldError
            message={standardPlanError}
            testId="use-deterministic-instead-error"
          />
          <Button
            icon="clipboard"
            className="nx-go"
            disabled={busy}
            onClick={onUseStandardPlan}
            data-testid="use-deterministic-instead"
          >
            {standardPlanPending ? "Planning…" : "Use the standard plan instead"}
          </Button>
        </>
      ) : null}

      <Button
        variant="ghost"
        icon="trash"
        className="nx-merge-discard"
        disabled={busy}
        data-testid="delete-cycle"
        onClick={onDiscard}
      >
        {rejecting ? "Reject this plan" : "Discard this draft"}
      </Button>
    </>
  );
}
