import { applyCardioBlock, isCardioBlockRow } from "./cardio-block";
import type {
  PlanCandidate,
  PlanDraftDay,
  PlanDraftPayload,
  PlannerProfile,
} from "./contract";
import { fillDaysToBudget, isShortfallWarning } from "./fill-to-budget";

/**
 * The last thing every planner's draft goes through before the gates judge it:
 * the app's own cardio taken out, the lifting filled toward the time it has,
 * and the cardio placed again into the time it was left.
 *
 * `fill` is off for a next cycle: its gates cap the sets each review action
 * offered, so lengthening a carried-over day would be refused there. The
 * cardio is placed either way, which is what makes the toggle reach the next
 * cycle.
 *
 * `previous` is where a cardio exercise the user swapped into the block is
 * looked for, and defaults to the draft itself. A model never sees the block,
 * so a model-written next cycle passes the carried-over days instead.
 *
 * Warnings this step wrote on an earlier pass — a draft from a planner that
 * already ran it — are replaced rather than repeated, so a day short by six
 * minutes is not also reported short by nine.
 */
export function finishDraft(
  draft: PlanDraftPayload,
  profile: PlannerProfile,
  pool: readonly PlanCandidate[],
  maxWarnings: number,
  {
    fill,
    previous = draft.days,
  }: { fill: boolean; previous?: readonly PlanDraftDay[] },
): PlanDraftPayload {
  const byId = new Map(pool.map((candidate) => [candidate.exerciseId, candidate]));
  const lifting = draft.days.map((day) => ({
    ...day,
    exercises: day.exercises.filter(
      (row) => !isCardioBlockRow(row, byId.get(row.exerciseId)),
    ),
  }));

  const filled = fill
    ? fillDaysToBudget(lifting, profile, pool)
    : { days: lifting, warnings: [] };
  const placed = applyCardioBlock(filled.days, profile, pool, previous);

  const kept = draft.warnings.filter(
    (warning) => !isShortfallWarning(warning) && !isCardioWarning(warning),
  );
  const fresh = [...filled.warnings, ...placed.warnings].filter(
    (warning) => !kept.includes(warning),
  );

  return {
    ...draft,
    days: placed.days,
    warnings: [...kept, ...fresh].slice(0, Math.max(maxWarnings, kept.length)),
  };
}

function isCardioWarning(warning: string): boolean {
  return warning.startsWith("Cardio was left off");
}
