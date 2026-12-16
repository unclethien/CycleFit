"use client";

import { TargetText } from "@/components/target-text";
import {
  actionLabel,
  ALLOWED_ACTION_SCOPE_LABELS,
} from "@/features/reviews/action-copy";
import {
  ALLOWED_ACTION_SCOPES,
  refreshProposalSchema,
  type AllowedActionView,
  type RefreshCandidate,
  type RefreshCandidateSource,
} from "@/lib/reviews/contract";
import { formatTarget, type TargetForm } from "@/lib/workouts/target-copy";

/**
 * A replacement's sets and rep range, as every screen writes a target. It
 * names no load, so the unit passed is never written.
 */
function candidateTarget(candidate: RefreshCandidate, form: TargetForm): string {
  return (
    formatTarget(
      { sets: candidate.sets, reps: { min: candidate.repMin, max: candidate.repMax } },
      "kg",
      form,
    ) ?? ""
  );
}

/**
 * What the engine says may be done next, and what may not be done yet.
 *
 * Each scope is its own list, and its rows are the moves that change
 * something. Nothing ranks the moves against each other, so none is marked
 * as the one to pick; a blocked move says so through its state. Blocked moves are folded rather than dropped:
 * "why can I not do this?" is one of the two questions the review exists to
 * answer, and an action that silently disappears reads as an app that forgot
 * about it. But a wall of moves nobody asked for buries the one that changes
 * the plan, so each scope keeps its blocked moves, with their reasons, behind
 * one closed "Why not other changes?" disclosure.
 *
 * Order is the server's — `allowed_actions.position` — so the same review reads
 * the same way every time it is opened, rather than in whatever order a
 * grouping pass happened to produce.
 */

/**
 * A row's test id: the kind, plus the exercise or day it applies to.
 *
 * The kind alone is not unique — nine of the thirteen are emitted once per
 * exercise and two once per workout day — so the target is appended. The
 * `review-action-<kind>` stem is still a prefix of every one of them.
 */
export function actionTestId(action: AllowedActionView): string {
  const target = action.exerciseId ?? action.workoutDayId;
  return target === null
    ? `review-action-${action.action}`
    : `review-action-${action.action}-${target}`;
}

/** Where a suggestion came from, said plainly. */
const CANDIDATE_SOURCE_LABELS: Record<RefreshCandidateSource, string> = {
  inspiration: "From your inbox",
  catalog: "From the library",
};

/**
 * The exercises a refresh offer would put in this one's place, best first.
 *
 * Read out of the action's own `proposed` payload with the shared schema rather
 * than cast: the review is stored as jsonb and the client may be newer than the
 * server that wrote it, so an offer this screen cannot parse is one it does not
 * list. Absent for every other kind, and for a refresh action that is blocked —
 * there is nothing to choose from when the engine is saying "not yet".
 */
function refreshCandidates(action: AllowedActionView): RefreshCandidate[] {
  if (action.action !== "refresh_exercise") return [];

  const parsed = refreshProposalSchema.safeParse(action.proposed);
  return parsed.success ? parsed.data.candidates : [];
}

function ActionRow({
  action,
  exerciseName,
}: {
  action: AllowedActionView;
  exerciseName: string | undefined;
}) {
  const candidates = refreshCandidates(action);

  return (
    <li
      className="nx-move"
      data-state={action.blocked ? "blocked" : "ready"}
      data-testid={actionTestId(action)}
    >
      <div className="nx-move-line">
        <div className="nx-move-main">
          <p className="nx-move-title">
            {actionLabel(action)}
            {exerciseName === undefined ? null : ` · ${exerciseName}`}
          </p>
          <p className="nx-move-text">{action.explanation}</p>
          {action.blockingReasons
            // The main line already says why when the block is the reason itself.
            .filter((reason) => reason.explanation !== action.explanation)
            .map((reason) => (
              <p className="nx-move-text" key={reason.reasonCode}>
                {reason.explanation}
              </p>
            ))}
        </div>
      </div>
      {candidates.length === 0 ? null : (
        <ul
          className="nx-move-candidates"
          data-testid={`${actionTestId(action)}-candidates`}
        >
          {candidates.map((candidate) => (
            <li
              key={candidate.exerciseId}
              data-testid={`refresh-candidate-${candidate.exerciseId}`}
            >
              <div className="nx-move-main">
                <p className="nx-move-title">{candidate.name}</p>
                <p className="nx-move-text">
                  <TargetText
                    text={candidateTarget(candidate, "compact")}
                    spoken={candidateTarget(candidate, "spoken")}
                  />
                </p>
              </div>
              <span className="nx-label">
                {CANDIDATE_SOURCE_LABELS[candidate.source]}
              </span>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

export function ReviewActions({
  actions,
  exerciseNames,
}: {
  actions: readonly AllowedActionView[];
  /** Exercise id to name, from the review's own metrics. */
  exerciseNames: ReadonlyMap<string, string>;
}) {
  const groups = ALLOWED_ACTION_SCOPES.map((scope) => {
    const inScope = actions.filter((action) => action.scope === scope);
    return {
      scope,
      ready: inScope.filter((action) => !action.blocked),
      blocked: inScope.filter((action) => action.blocked),
    };
  }).filter((group) => group.ready.length + group.blocked.length > 0);

  if (groups.length === 0) return null;

  const row = (action: AllowedActionView) => (
    <ActionRow
      key={action.id}
      action={action}
      exerciseName={
        action.exerciseId === null ? undefined : exerciseNames.get(action.exerciseId)
      }
    />
  );

  return (
    <>
      {groups.map((group) => (
        <section
          key={group.scope}
          className="nx-box"
          data-testid={`review-actions-${group.scope}`}
        >
          <h2 className="nx-box-head">{ALLOWED_ACTION_SCOPE_LABELS[group.scope]}</h2>
          {group.ready.length === 0 ? null : (
            /* Every move here is on offer and none is ranked above another,
               so none carries a badge: the blocked ones sit in the fold below. */
            <ul>{group.ready.map(row)}</ul>
          )}
          {group.blocked.length === 0 ? null : (
            <details
              className="nx-fold nx-move-why"
              data-testid={`review-actions-${group.scope}-blocked`}
            >
              <summary>Why not other changes?</summary>
              <ul>{group.blocked.map(row)}</ul>
            </details>
          )}
        </section>
      ))}
    </>
  );
}
