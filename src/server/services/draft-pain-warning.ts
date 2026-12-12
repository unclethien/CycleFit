import "server-only";

import type { PlanCandidate, PlanDraftPayload } from "@/domain/planning/contract";
import { painWarningOf, withLeadingWarning } from "@/domain/planning/pain-warning";
import { historySinceOf } from "@/domain/progression/starting-load";
import {
  MAX_PLAN_DRAFT_WARNINGS,
  MAX_WARNING_LENGTH,
} from "@/server/ai/schemas/plan-draft";
import { findPainFlagRows } from "@/server/repositories/session-reads";

/**
 * The pain warning for the exercises of a whole-plan draft, or null when none
 * of them was flagged (`painWarningOf`). Read from the exercise logs over the
 * window the history reads use, ending at `now`: a flag older than that holds
 * nothing, as it holds nothing for Kai's edits.
 */
export async function readDraftPainWarning(
  userId: string,
  days: readonly { exercises: readonly { exerciseId: string }[] }[],
  nameOf: (exerciseId: string) => string | undefined,
  now: Date,
): Promise<string | null> {
  const exerciseIds = [
    ...new Set(days.flatMap((day) => day.exercises.map((row) => row.exerciseId))),
  ];
  if (exerciseIds.length === 0) return null;
  const logs = await findPainFlagRows(userId, exerciseIds, historySinceOf(now));
  return painWarningOf(exerciseIds, logs, nameOf, MAX_WARNING_LENGTH);
}

/**
 * A drafted plan with the pain warning first, in its stored payload and in the
 * warnings handed back with it, each within the stored draft's cap. Names come
 * from the pool the plan was drawn from. Unchanged when nothing was flagged.
 */
export async function withDraftPainWarning<
  T extends { payload: PlanDraftPayload; warnings: string[] },
>(userId: string, drafted: T, pool: readonly PlanCandidate[], now: Date): Promise<T> {
  const names = new Map(
    pool.map((candidate) => [candidate.exerciseId, candidate.name]),
  );
  const warning = await readDraftPainWarning(
    userId,
    drafted.payload.days,
    (exerciseId) => names.get(exerciseId),
    now,
  );
  if (warning === null) return drafted;
  return {
    ...drafted,
    payload: {
      ...drafted.payload,
      warnings: withLeadingWarning(
        drafted.payload.warnings,
        warning,
        MAX_PLAN_DRAFT_WARNINGS,
      ),
    },
    warnings: withLeadingWarning(drafted.warnings, warning, MAX_PLAN_DRAFT_WARNINGS),
  };
}
