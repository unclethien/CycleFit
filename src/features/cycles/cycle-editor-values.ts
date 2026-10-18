import { z } from "zod";

import type { PlanWeek } from "@/lib/cycles/cycle-length";
import { formatDateRange } from "@/lib/cycles/describe";
import {
  cycleEndDate,
  cyclePlanSchema,
  type CyclePlanExerciseInput,
  type CyclePlanInput,
} from "@/lib/cycles/plan-input";
import type { EditableCycle } from "@/server/repositories/cycle-editor";
import type { PlanDraftDigest } from "@/server/repositories/plan-drafts";

/**
 * What the cycle editor works out from data alone: the form's starting values
 * from a stored cycle, whether two drafts are the same saved plan, why the
 * engine's plan is on screen, and how a start date and the plan's weeks read.
 */

export function toFormValues(cycle: EditableCycle): CyclePlanInput {
  return {
    startsOn: cycle.startsOn,
    goal: cycle.goal,
    days: cycle.days.map((day) => ({
      dayOffset: day.dayOffset,
      name: day.name,
      isRest: day.isRest,
      estimatedMinutes: day.estimatedMinutes,
      ...(day.notes === null ? {} : { notes: day.notes }),
      groups: day.groups.map((group) => ({
        id: group.id,
        kind: group.kind,
        label: group.label,
        rounds: group.rounds,
        restSecondsAfter: group.restSecondsAfter,
      })),
      exercises: day.exercises.map((exercise) => ({
        id: exercise.id,
        exerciseId: exercise.exerciseId,
        groupId: exercise.groupId,
        sets: exercise.sets,
        plannedSets: exercise.plannedSets,
        repMin: exercise.repMin,
        repMax: exercise.repMax,
        targetLoadKg: exercise.targetLoadKg,
        // Round-tripped untouched, so saving a plan never strips who owns a load.
        ...(exercise.targetLoadSource == null
          ? {}
          : { targetLoadSource: exercise.targetLoadSource }),
        trainingMaxKg: exercise.trainingMaxKg,
        percentOfMax: exercise.percentOfMax,
        targetAssistedLoadKg: exercise.targetAssistedLoadKg,
        targetRir: exercise.targetRir,
        targetRpe: exercise.targetRpe,
        targetDurationSeconds: exercise.targetDurationSeconds,
        targetDistanceM: exercise.targetDistanceM,
        restSeconds: exercise.restSeconds,
        // The repository types these as plain strings because they come back
        // from Drizzle as the column type; the enum tuples they belong to are
        // pinned against the Postgres enums by unit test.
        progressionStrategy:
          exercise.progressionStrategy as CyclePlanExerciseInput["progressionStrategy"],
        sourceType: exercise.sourceType as CyclePlanExerciseInput["sourceType"],
        ...(exercise.note === null ? {} : { note: exercise.note }),
      })),
    })),
  };
}

/**
 * Why the engine's plan is on screen after a model was asked, if it was.
 *
 * Read off the draft digest rather than taken as a prop: the reason is decided
 * when the draft is written, and by the time the plan screen renders it the
 * request that planned it is long over. Parsed rather than dereferenced
 * because the digest comes from a jsonb payload some other build may have
 * written, where the field is simply absent.
 */
const fallbackReasonSchema = z.object({ fallbackReason: z.string().nullish() });

export function fallbackReasonOf(draft: PlanDraftDigest | null): string | null {
  const parsed = fallbackReasonSchema.safeParse(draft);
  return parsed.success ? (parsed.data.fallbackReason ?? null) : null;
}

/**
 * The plan as the server would store it, rendered so two of them can be
 * compared.
 *
 * Compared after normalization rather than field by field, because the form
 * holds strings where the payload holds numbers: `"5"` and `5` are the same
 * saved plan and must not read as an unsaved edit. A draft that does not
 * currently validate has no fingerprint at all, which is the right answer — it
 * is certainly not what was last saved.
 */
export function planFingerprint(values: unknown): string | null {
  const parsed = cyclePlanSchema.safeParse(values);
  return parsed.success ? JSON.stringify(parsed.data) : null;
}

/** The dates one plan week covers, or null while the start date is unreadable. */
export function weekRange(startsOn: string | undefined, week: PlanWeek): string | null {
  if (!startsOn || !isLocalDate(startsOn)) return null;
  return formatDateRange(
    cycleEndDate(startsOn, week.first + 1),
    cycleEndDate(startsOn, week.last + 1),
  );
}

/** The day indexes one plan week holds, in order. */
export function dayIndexes(week: PlanWeek): number[] {
  return Array.from(
    { length: week.last - week.first + 1 },
    (_, day) => week.first + day,
  );
}

/** Whether the start date input holds a whole date yet. */
export function isLocalDate(value: string): boolean {
  return z.iso.date().safeParse(value).success;
}
