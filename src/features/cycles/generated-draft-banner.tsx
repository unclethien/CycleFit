"use client";

import { useEffect, useRef, useState } from "react";

import { Icon } from "@/components/icon";
import { Button, FieldError } from "@/components/nx";
import { TRAINING_CYCLE_SOURCE_LABELS } from "@/lib/cycles/labels";
import { DraftingProgress } from "@/features/cycles/drafting-progress";
import { StartWithUnmetNote } from "@/features/cycles/plan-change-preview";
import type { PlanDraftDigest } from "@/server/repositories/plan-drafts";

/**
 * What a proposed cycle says for itself, above the editor that can change it.
 *
 * A generated plan is a suggestion until a person starts it (docs/AI_SAFETY.md,
 * the human-approval step), and this is where that person is told what they are
 * being asked to agree to: who wrote it, what it set out to do, and what it
 * could not honour. The warnings are the honest half — a home setup with two
 * dumbbells has no loaded carries, and saying so beats a plan that quietly
 * left the slot out.
 */

export function GeneratedDraftBanner({
  source,
  draft,
  aiEnabled,
  onRegenerate,
  regenerating = false,
  disabled = false,
  error = null,
  showWarnings = true,
  isDraft = true,
  edited = false,
}: {
  source: "manual" | "deterministic" | "ai";
  /** Null when the draft's payload is from an older shape than this build. */
  draft: PlanDraftDigest | null;
  aiEnabled: boolean;
  onRegenerate: () => void;
  regenerating?: boolean;
  /**
   * True while something else is already working on this draft. Regenerating
   * replaces the row a save or an activation is in the middle of, so the offer
   * is withdrawn rather than left to race.
   */
  disabled?: boolean;
  error?: string | null;
  /**
   * False where the change panel below already lists them: the same sentence
   * printed twice reads as two problems rather than one.
   */
  showWarnings?: boolean;
  /** False once the cycle is live: "nothing is live" is a draft's sentence. */
  isDraft?: boolean;
  /**
   * The user has changed this draft, on screen or saved. Regenerating throws
   * those changes away, so it asks first.
   */
  edited?: boolean;
}) {
  const label = TRAINING_CYCLE_SOURCE_LABELS[source];
  const [confirming, setConfirming] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const wasConfirming = useRef(false);

  // The confirm replaces the button that was pressed, which would drop focus
  // with it. Focus moves to the safe answer when it opens, and back to the
  // button when the user keeps their changes.
  useEffect(() => {
    if (confirming)
      body.current?.querySelector<HTMLElement>("[data-autofocus]")?.focus();
    else if (wasConfirming.current)
      body.current?.querySelector<HTMLElement>("[data-regenerate-trigger]")?.focus();
    wasConfirming.current = confirming;
  }, [confirming]);

  // A cycle the user wrote needs no banner, and there is nothing to say about
  // one whose draft cannot be read.
  if (label === null) return null;

  return (
    <section className="nx-box" aria-label="About this plan" data-testid="draft-banner">
      <h2 className="nx-box-head">
        <span className="nx-label" data-testid="draft-source">
          <Icon name={source === "ai" ? "sparkles" : "clipboard"} />
          {label}
        </span>
      </h2>

      <div className="nx-draft-body" ref={body}>
        {draft === null ? null : (
          <>
            <p data-testid="draft-summary">{draft.summary}</p>

            {draft.startWithUnmet ? (
              <StartWithUnmetNote
                unmet={draft.startWithUnmet}
                className="nx-draft-note"
              />
            ) : null}

            {draft.warnings.length === 0 || !showWarnings ? null : (
              <ul className="nx-draft-warnings" data-testid="draft-warnings">
                {draft.warnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            )}
          </>
        )}

        {isDraft ? (
          <p className="nx-draft-note">
            Nothing is live until you start it. Change anything you like first.
          </p>
        ) : null}

        <FieldError message={error ?? undefined} testId="regenerate-error" />

        <DraftingProgress state={regenerating ? "drafting" : "idle"} />

        {/* Regenerating without a model would hand back the same template, so
            the offer only exists when there is something else to ask. */}
        {aiEnabled && confirming && !regenerating ? (
          <div className="grid gap-2" data-testid="regenerate-confirm">
            <p className="nx-draft-note">
              Plan again? The changes you made to this plan are replaced by the new one.
            </p>
            <div className="flex gap-2">
              <Button
                variant="primary"
                size="sm"
                icon="reset"
                disabled={disabled}
                onClick={() => {
                  setConfirming(false);
                  onRegenerate();
                }}
                data-testid="regenerate-confirmed"
              >
                Replace my plan
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setConfirming(false)}
                data-autofocus
                data-testid="regenerate-keep"
              >
                Keep my changes
              </Button>
            </div>
          </div>
        ) : aiEnabled ? (
          <Button
            variant="ghost"
            size="sm"
            icon="reset"
            disabled={regenerating || disabled}
            onClick={() => {
              if (edited) setConfirming(true);
              else onRegenerate();
            }}
            data-regenerate-trigger
            data-testid="regenerate-cycle"
          >
            {regenerating ? "Planning…" : "Regenerate"}
          </Button>
        ) : null}
      </div>
    </section>
  );
}
