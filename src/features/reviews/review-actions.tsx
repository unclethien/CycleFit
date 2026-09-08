"use client";

import {
  ALLOWED_ACTION_LABELS,
  ALLOWED_ACTION_SCOPE_LABELS,
} from "@/features/reviews/action-copy";
import { ALLOWED_ACTION_SCOPES, type AllowedActionView } from "@/lib/reviews/contract";

/**
 * What the engine says may be done next, and what may not be done yet.
 *
 * Blocked moves are listed rather than hidden: "why can I not do this?" is one
 * of the two questions the review exists to answer, and an action that
 * silently disappears reads as an app that forgot about it. They are dimmed
 * and carry their reasons.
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

function ActionRow({
  action,
  exerciseName,
}: {
  action: AllowedActionView;
  exerciseName: string | undefined;
}) {
  return (
    <div
      className={action.blocked ? "item blocked" : "item"}
      data-testid={actionTestId(action)}
    >
      <div className="grow">
        <div className="tt">
          {ALLOWED_ACTION_LABELS[action.action]}
          {exerciseName === undefined ? null : ` · ${exerciseName}`}
        </div>
        <div className="ss">{action.explanation}</div>
        {action.blockingReasons
          // The main line already says why when the block is the reason itself.
          .filter((reason) => reason.explanation !== action.explanation)
          .map((reason) => (
            <div className="ss" key={reason.reasonCode}>
              {reason.explanation}
            </div>
          ))}
      </div>
      <span className={action.blocked ? "tag" : "tag acc"}>
        {action.blocked ? "Blocked" : "Ready"}
      </span>
    </div>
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
  const groups = ALLOWED_ACTION_SCOPES.map((scope) => ({
    scope,
    actions: actions.filter((action) => action.scope === scope),
  })).filter((group) => group.actions.length > 0);

  if (groups.length === 0) return null;

  return (
    <>
      {groups.map((group) => (
        <section key={group.scope} data-testid={`review-actions-${group.scope}`}>
          <h4 className="sec">{ALLOWED_ACTION_SCOPE_LABELS[group.scope]}</h4>
          <div className="list">
            {group.actions.map((action) => (
              <ActionRow
                key={action.id}
                action={action}
                exerciseName={
                  action.exerciseId === null
                    ? undefined
                    : exerciseNames.get(action.exerciseId)
                }
              />
            ))}
          </div>
        </section>
      ))}
    </>
  );
}
