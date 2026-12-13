import type { EditPreview, PlanEditChange } from "@/lib/cycles/plan-change-client";

/**
 * Whether a proposed edit changes nothing at all.
 *
 * A change's before and after carry only the exercise, sets, rep range, load
 * and duration. For most modes the server writes more than that (rest, where
 * the load came from), and a removal can have equal bundles by design, so
 * equal bundles say "nothing changes" only where the bundle is the whole of
 * the write: the app's computed option and the coach's own targets.
 *
 * Decided on the typed values, never on rendered text: two loads that print
 * the same after rounding are still two different loads.
 */

type Bundle = PlanEditChange["before"];

const WHOLE_BUNDLE_MODES: readonly string[] = ["permission", "coach_targets"];

export function sameTargets(before: Bundle, after: Bundle): boolean {
  return (
    before.exerciseId === after.exerciseId &&
    before.sets === after.sets &&
    before.repMin === after.repMin &&
    before.repMax === after.repMax &&
    before.targetLoad === after.targetLoad &&
    before.targetDurationSeconds === after.targetDurationSeconds
  );
}

/** True when every change is a whole-bundle edit whose values stay the same. */
export function isUnchangedEdit(preview: Pick<EditPreview, "changes">): boolean {
  return (
    preview.changes.length > 0 &&
    preview.changes.every(
      (change) =>
        WHOLE_BUNDLE_MODES.includes(change.mode) &&
        sameTargets(change.before, change.after),
    )
  );
}
