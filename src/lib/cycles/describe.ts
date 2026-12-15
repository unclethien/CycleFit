import { EXERCISE_GROUP_KIND_LABELS } from "@/lib/cycles/labels";
import type { ExerciseGroupKind } from "@/lib/cycles/plan-input";
import { entryUnitFor, type UnitSystem } from "@/lib/workouts/load-units";
import { sidesFor } from "@/lib/workouts/modality";
import { formatRest } from "@/lib/workouts/rest-timer";
import {
  formatTarget,
  plannedTarget,
  type TargetForm,
} from "@/lib/workouts/target-copy";
import type { PlannedSets } from "@/domain/workouts/planned-set-prescription";

/**
 * What the cycle builder prints for a planned exercise and for a cycle's dates.
 *
 * Pure and browser-bundled: the list is a Server Component and the editor a
 * client one, and both read the same words so a cycle looks the same on its
 * card as it does open.
 */

export type DescribedExercise = {
  plannedSets?: PlannedSets | null | undefined;
  sets?: number | null | undefined;
  repMin?: number | null | undefined;
  repMax?: number | null | undefined;
  targetLoadKg?: number | null | undefined;
  targetAssistedLoadKg?: number | null | undefined;
  targetDurationSeconds?: number | null | undefined;
  targetDistanceM?: number | string | null | undefined;
  restSeconds?: number | null | undefined;
  /** The exercise's sides: one-sided work is done on each side. */
  laterality?: string | null | undefined;
};

/** A timed target is one with a duration and no rep range at all. */
export function isTimedTarget(exercise: DescribedExercise): boolean {
  return (
    exercise.targetDurationSeconds != null &&
    exercise.repMin == null &&
    exercise.repMax == null
  );
}

/**
 * `3 × 8–12 · 60 kg · rest 1:30`, dropping whatever is not set.
 *
 * The target is written by `formatTarget`, the same words Today, the briefing
 * and the logger use, one-sided work "each side" as they say it; rest follows
 * it, and a rest of zero (a superset partner
 * going straight into the next) reads "no rest". Loads are stored in
 * kilograms and read back in the user's own unit, so the row says the same
 * number the exercise sheet shows. `empty` is what a row with no targets says:
 * the editor invites a tap, a read-only view cannot. `form` "spoken" is the
 * row for a screen reader.
 */
export function exerciseLine(
  exercise: DescribedExercise,
  unitSystem: UnitSystem = "metric",
  empty = "Tap to set targets",
  form: TargetForm = "compact",
): string {
  const unit = entryUnitFor(unitSystem);
  const eachSide = sidesFor(exercise.laterality).length === 2;
  const target = formatTarget(plannedTarget(exercise, unit, { eachSide }), unit, form);
  const parts = target === null ? [] : [target];

  if (exercise.restSeconds != null) {
    parts.push(
      exercise.restSeconds === 0
        ? "no rest"
        : `rest ${formatRest(exercise.restSeconds)}`,
    );
  }

  return parts.length === 0 ? empty : parts.join(form === "compact" ? " · " : ", ");
}

function utcDate(localDate: string): Date | null {
  const date = new Date(`${localDate}T00:00:00Z`);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** `Sep 7 – Sep 20`, in the device's own words; the raw dates if either is unreadable. */
export function formatDateRange(startsOn: string, endsOn: string): string {
  const start = utcDate(startsOn);
  const end = utcDate(endsOn);
  if (start === null || end === null) return `${startsOn} – ${endsOn}`;

  const format = new Intl.DateTimeFormat(undefined, {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
  return `${format.format(start)} – ${format.format(end)}`;
}

/** The weekday and date a cycle day lands on, or "" while the start is unreadable. */
export function dayDate(startsOn: string, dayOffset: number): string {
  const date = utcDate(startsOn);
  if (date === null) return "";
  date.setUTCDate(date.getUTCDate() + dayOffset);

  return new Intl.DateTimeFormat(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  }).format(date);
}

/** `Superset A`, or `Superset 2` when the group has no label of its own. */
export function groupTitle(
  group: { kind?: ExerciseGroupKind | undefined; label?: string | null | undefined },
  index: number,
): string {
  const label = group.label?.trim();
  return `${EXERCISE_GROUP_KIND_LABELS[group.kind ?? "normal"]} ${label || index + 1}`;
}
