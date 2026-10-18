import { setVariantFor, variantHasField } from "@/lib/workouts/modality";
import { plannedSetsSchema, type PlannedSets } from "./planned-set-prescription";

/**
 * Whether a planned exercise's targets are ones its exercise could ever show.
 *
 * Pure, and here rather than under `src/server/` because two callers now need
 * it from opposite sides of the boundary: activation re-checks a persisted
 * tree, and the first-cycle gate validator checks a draft that has never been
 * written. A `server-only` module cannot answer the second question.
 *
 * The numeric fields arrive as strings because that is how Drizzle hands back
 * `numeric` columns; the check only asks whether a value is present at all, so
 * the shape stays as the database produces it and callers do not stringify
 * numbers just to ask.
 */

export type CanonicalExercise = {
  modality: string;
  laterality: string | null;
  /** The exercise's own flag: a set of it records assistance, never a load. */
  assisted?: boolean | null | undefined;
  targetAssistedLoadKg?: string | null;
};

export type PlannedTargets = {
  plannedSets?: PlannedSets | null | undefined;
  repMin: number | null;
  repMax: number | null;
  targetLoadKg: string | null;
  targetAssistedLoadKg: string | null;
  targetRir: number | null;
  targetRpe: string | null;
  targetDurationSeconds: number | null;
  targetDistanceM: string | null;
};

/** Validates persisted plan targets before activation. */
export function validatePlannedTargets(
  exercise: CanonicalExercise,
  targets: PlannedTargets,
): string | null {
  const variant = setVariantFor({
    ...exercise,
    targetAssistedLoadKg: targets.targetAssistedLoadKg,
  });

  // A load target on an assisted exercise is carried but never used: the set
  // row asks for assistance, the plan screens and the logger leave the load
  // out, and nothing reads it. Refusing it instead would fail a plan for a
  // number nobody sees, since any writer (the seeding of a starting weight, an
  // editor save, a coach edit) can leave one behind. Only the exercise's own
  // flag earns this: a load beside a mere assisted target is still a mistake.
  const inertLoad = exercise.assisted === true && variant.kind === "assisted";

  const checks = [
    [inertLoad ? null : targets.targetLoadKg, "load", "targetLoadKg"],
    [targets.targetAssistedLoadKg, "assistedLoad", "targetAssistedLoadKg"],
    [targets.repMin ?? targets.repMax, "reps", "rep range"],
    [targets.targetDurationSeconds, "duration", "targetDurationSeconds"],
    [targets.targetDistanceM, "distance", "targetDistanceM"],
  ] as const;

  const individual =
    targets.plannedSets == null
      ? null
      : plannedSetsSchema.safeParse(targets.plannedSets);
  if (individual && !individual.success) return "Invalid individual set targets.";
  for (const set of individual?.data?.items ?? []) {
    if (set.reps !== null && !variantHasField(variant, "reps"))
      return "Individual rep targets are not valid for this exercise.";
    if (set.durationSeconds !== null && !variantHasField(variant, "duration"))
      return "Individual duration targets are not valid for this exercise.";
  }

  for (const [value, field, label] of checks) {
    if (value !== null && !variantHasField(variant, field)) {
      return `${label} is not valid for a ${variant.kind} exercise.`;
    }
  }

  if (
    (targets.targetRir !== null || targets.targetRpe !== null) &&
    !variantHasField(variant, "effort")
  ) {
    return `Effort is not valid for a ${variant.kind} exercise.`;
  }
  if (targets.targetRir !== null && targets.targetRpe !== null) {
    return "A planned exercise cannot target both RIR and RPE.";
  }

  return null;
}
