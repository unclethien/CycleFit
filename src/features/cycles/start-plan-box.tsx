"use client";

import { Icon } from "@/components/icon";
import { Button, FieldError } from "@/components/nx";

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
  busy,
  starting,
  saving,
  onStart,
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
  busy: boolean;
  starting: boolean;
  saving: boolean;
  onStart: () => void;
  /** The actions only a stored draft offers, after the two main ones. */
  children?: React.ReactNode;
}) {
  return (
    <section className="nx-box nx-merge" data-rail aria-label="Start this plan">
      <div
        className="nx-merge-status"
        data-state={
          hasFormErrors || saveError !== undefined || activateError !== undefined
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
        <FieldError message={daysError} testId="days-error" />

        <FieldError message={saveError} testId="save-error" />

        <FieldError message={activateError} testId="activate-error" />

        <FieldError
          message={
            staleStart
              ? "The plan changed while it was being saved, so it was not started. Your changes are saved on screen — start it again to begin this version."
              : undefined
          }
          testId="start-stale-edits"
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
