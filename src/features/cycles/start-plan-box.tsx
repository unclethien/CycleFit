"use client";

import Link from "next/link";

import { Icon } from "@/components/icon";
import { Button, FieldError } from "@/components/nx";
import {
  describePlanProblem,
  type PlanProblem,
} from "@/domain/workouts/planned-targets";
import { dayDate } from "@/lib/cycles/describe";

import type { RunningPlan } from "./start-gate";

/**
 * Whether Start is on offer, and if not, why: another plan is running, or the
 * plan has nothing in it to train yet.
 */
export type StartGate =
  | { kind: "open" }
  | {
      kind: "running";
      plan: RunningPlan;
      successor: boolean;
      /** Its last day has passed; it stays the active plan until one follows it. */
      ended: boolean;
    }
  | { kind: "empty" };

const EMPTY_PLAN_REASON = "Add an exercise to at least one day to start this plan.";

/**
 * Said in place of Start while another plan runs: which plan, until when, and
 * a way to it. There is no way to end that plan from here.
 */
function RunningPlanNote({
  plan,
  successor,
  ended,
  testId,
}: {
  plan: RunningPlan;
  successor: boolean;
  ended: boolean;
  testId: string;
}) {
  const name = plan.goal ? `Your current plan, “${plan.goal}”,` : "Your current plan";
  return (
    <div className="nx-start-blocked" data-testid={testId}>
      <p>
        {ended
          ? `${name} ended on ${dayDate(plan.endsOn, 0)} and is still the active plan. One plan runs at a time, so end that plan to start this one.`
          : `${name} runs until ${dayDate(plan.endsOn, 0)}. ${
              successor
                ? "This plan can start the day after it ends."
                : "One plan runs at a time, so this one can start once that plan has ended."
            }`}
      </p>
      <Link
        href={`/plan/${plan.id}`}
        className="nx-start-blocked-link"
        data-testid={`${testId}-link`}
      >
        Open the running plan
        <Icon name="chevronRight" />
      </Link>
    </div>
  );
}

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
  gate,
  onStart,
  onShowProblem,
}: {
  errors: StartErrors;
  gate: StartGate;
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
      {gate.kind === "running" ? (
        <RunningPlanNote
          plan={gate.plan}
          successor={gate.successor}
          ended={gate.ended}
          testId="start-blocked-top"
        />
      ) : (
        <>
          <p className="nx-startbar-text" id="start-bar-text">
            {gate.kind === "empty"
              ? EMPTY_PLAN_REASON
              : "Starting saves what is on screen and makes this the plan Today follows."}
          </p>
          <Button
            variant="tinted"
            icon="play"
            size="sm"
            disabled={busy || gate.kind === "empty"}
            aria-describedby="start-bar-text"
            onClick={onStart}
            data-testid="activate-cycle-top"
          >
            {starting ? "Starting…" : "Start this plan"}
          </Button>
        </>
      )}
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
  gate,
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
  gate: StartGate;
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
            : gate.kind === "open"
              ? undefined
              : "blocked"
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
          <p className="nx-merge-text" id="start-box-text">
            {gate.kind === "empty"
              ? EMPTY_PLAN_REASON
              : gate.kind === "running"
                ? "Another plan is running, so this one waits as a draft."
                : "Starting saves what is on screen and makes this the plan Today follows."}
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

        {gate.kind === "running" ? (
          <RunningPlanNote
            plan={gate.plan}
            successor={gate.successor}
            ended={gate.ended}
            testId="start-blocked"
          />
        ) : (
          <Button
            variant="primary"
            icon="play"
            className="nx-go"
            disabled={busy || gate.kind === "empty"}
            aria-describedby="start-box-text"
            onClick={onStart}
            data-testid="activate-cycle"
          >
            {starting ? "Starting…" : "Start this plan"}
          </Button>
        )}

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
