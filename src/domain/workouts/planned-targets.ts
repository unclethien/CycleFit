import { setVariantFor, variantHasField } from "@/lib/workouts/modality";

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
  targetAssistedLoadKg?: string | null;
};

export type PlannedTargets = {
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

  const checks = [
    [targets.targetLoadKg, "load", "targetLoadKg"],
    [targets.targetAssistedLoadKg, "assistedLoad", "targetAssistedLoadKg"],
    [targets.repMin ?? targets.repMax, "reps", "rep range"],
    [targets.targetDurationSeconds, "duration", "targetDurationSeconds"],
    [targets.targetDistanceM, "distance", "targetDistanceM"],
  ] as const;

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
