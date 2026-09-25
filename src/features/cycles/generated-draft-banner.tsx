"use client";

import { Button } from "@/components/controls";
import { Icon } from "@/components/icon";
import { TRAINING_CYCLE_SOURCE_LABELS } from "@/lib/cycles/labels";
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
}) {
  const label = TRAINING_CYCLE_SOURCE_LABELS[source];

  // A cycle the user wrote needs no banner, and there is nothing to say about
  // one whose draft cannot be read.
  if (label === null) return null;

  return (
    <section className="card" aria-label="About this plan" data-testid="draft-banner">
      <h2>
        <span className="tag" data-testid="draft-source">
          <Icon name={source === "ai" ? "sparkles" : "clipboard"} />
          {label}
        </span>
      </h2>

      {draft === null ? null : (
        <>
          <p className="small" data-testid="draft-summary">
            {draft.summary}
          </p>

          {draft.warnings.length === 0 || !showWarnings ? null : (
            <ul className="small dim" data-testid="draft-warnings">
              {draft.warnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          )}
        </>
      )}

      <p className="small dim">
        Nothing is live until you start it. Change anything you like first.
      </p>

      {error === null ? null : (
        <p className="small err" role="alert" data-testid="regenerate-error">
          {error}
        </p>
      )}

      {/* Regenerating without a model would hand back the same template, so
          the offer only exists when there is something else to ask. */}
      {aiEnabled ? (
        <Button
          variant="ghost"
          icon="reset"
          disabled={regenerating || disabled}
          onClick={onRegenerate}
          data-testid="regenerate-cycle"
        >
          {regenerating ? "Planning…" : "Regenerate"}
        </Button>
      ) : null}
    </section>
  );
}
