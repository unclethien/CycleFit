import type { PlannedSets } from "@/domain/workouts/planned-set-prescription";
import { bucketForSlug } from "@/domain/planning/pattern-slugs";
import {
  selectTimeBudgetVariant,
  type TimeBudgetGroup,
  type TimeBudgetSlot,
} from "@/domain/workouts/time-budget-variant";

/**
 * Ending a stored day sooner so it fits the session the user has.
 *
 * The same selector the "Short on time?" choice uses, over a plan's own rows
 * instead of a start context: whole units leave from the end, the day's first
 * unit and every main push, pull, hinge and knee lift stay, and nothing inside
 * a kept unit is shortened or re-timed. Cardio is held back as well, because
 * the user turned it on to finish a session with it and a trim that dropped it
 * first would undo that choice.
 *
 * Generic over the caller's row types so what survives is the caller's own row,
 * untouched, and the caller decides what to do with the ones that did not.
 *
 * `keep` names rows the day must not lose while anything else can go, as the
 * selector already holds back a cardio row: the caller passes the rows that are
 * a muscle group's only work, so an extra goes before a group's last lift. When
 * holding them leaves the day over the session, the day is trimmed as if none
 * were held, and the session wins.
 */

export type TrimmableExercise = {
  id: string;
  groupId: string | null;
  laterality?: string | null | undefined;
  modality?: string | null | undefined;
  sets: number | null;
  repMin: number | null;
  repMax: number | null;
  targetDurationSeconds: number | null;
  restSeconds: number | null;
  plannedSets?: PlannedSets | null | undefined;
  /** The rank-1 movement pattern, which decides what the selector protects. */
  primaryPatternSlug?: string | null | undefined;
};

export type TrimmableGroup = {
  id: string;
  kind: "normal" | "superset" | "circuit";
  restSecondsAfter: number | null;
};

export type DayTrim<E extends TrimmableExercise, G extends TrimmableGroup> = {
  /**
   * `fits`: nothing to do. `trimmed`: units were dropped. `over`: the protected
   * work alone still runs past the session. `unmeasurable`: a row has too
   * little to estimate. `invalid-budget`: the session length is not one the
   * selector accepts. Everything but `trimmed` returns the day unchanged.
   */
  status: "fits" | "trimmed" | "over" | "unmeasurable" | "invalid-budget";
  exercises: E[];
  groups: G[];
  droppedExerciseIds: string[];
};

export function trimDayToSession<E extends TrimmableExercise, G extends TrimmableGroup>(
  day: { isRest: boolean; exercises: E[]; groups: G[] },
  budgetMinutes: number,
  keep: ReadonlySet<E> = new Set(),
): DayTrim<E, G> {
  const held = trimHolding(day, budgetMinutes, keep);
  return held.status === "over" && keep.size > 0
    ? trimHolding(day, budgetMinutes, new Set())
    : held;
}

function trimHolding<E extends TrimmableExercise, G extends TrimmableGroup>(
  day: { isRest: boolean; exercises: E[]; groups: G[] },
  budgetMinutes: number,
  keep: ReadonlySet<E>,
): DayTrim<E, G> {
  const unchanged = (status: DayTrim<E, G>["status"]): DayTrim<E, G> => ({
    status,
    exercises: day.exercises,
    groups: day.groups,
    droppedExerciseIds: [],
  });
  if (day.isRest || day.exercises.length === 0) return unchanged("fits");

  const groupPosition = new Map<string, number>();
  const slots: TimeBudgetSlot[] = day.exercises.map((exercise, position) => {
    let inGroup: number | null = null;
    if (exercise.groupId !== null) {
      inGroup = groupPosition.get(exercise.groupId) ?? 0;
      groupPosition.set(exercise.groupId, inGroup + 1);
    }
    return {
      id: exercise.id,
      position,
      groupId: exercise.groupId,
      groupPosition: inGroup,
      laterality: exercise.laterality ?? null,
      sets: exercise.sets,
      repMin: exercise.repMin,
      repMax: exercise.repMax,
      targetDurationSeconds: exercise.targetDurationSeconds,
      restSeconds: exercise.restSeconds,
      plannedSets: exercise.plannedSets ?? null,
      // An unknown pattern protects the unit, which is how cardio and a kept
      // row are held back: neither earns a warm-up either way, so the estimate
      // is the same.
      patternBucket:
        exercise.modality === "cardio" || keep.has(exercise)
          ? null
          : bucketForSlug(exercise.primaryPatternSlug),
    };
  });
  const groups: TimeBudgetGroup[] = day.groups.map((group, position) => ({
    id: group.id,
    kind: group.kind,
    restSecondsAfter: group.restSecondsAfter,
    position,
  }));

  const selection = selectTimeBudgetVariant({ slots, groups, budgetMinutes });
  switch (selection.status) {
    case "invalid-budget":
      return unchanged("invalid-budget");
    case "unmeasurable":
      return unchanged("unmeasurable");
    case "full-fits":
      return unchanged("fits");
    case "infeasible":
      return unchanged("over");
    case "variant": {
      const kept = new Set(selection.acceptedSlotIds);
      const exercises = day.exercises.filter((exercise) => kept.has(exercise.id));
      const groupIds = new Set(exercises.flatMap((exercise) => exercise.groupId ?? []));
      return {
        status: "trimmed",
        exercises,
        groups: day.groups.filter((group) => groupIds.has(group.id)),
        droppedExerciseIds: selection.deferredSlotIds,
      };
    }
  }
}
