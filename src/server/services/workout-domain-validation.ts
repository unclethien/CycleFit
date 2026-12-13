import "server-only";

import type { CanonicalExercise } from "@/domain/workouts/planned-targets";
import { setVariantFor, sidesFor, variantHasField } from "@/lib/workouts/modality";
import {
  MAX_SET_LOGS_PER_EXERCISE,
  type SetMeasurementCorrection,
} from "@/lib/workouts/operations";

/**
 * `validatePlannedTargets` and its `CanonicalExercise` moved to
 * `@/domain/workouts/planned-targets` so the first-cycle gate validator, which
 * is pure and never touches the database, can run the same check activation
 * runs. Re-exported here so every existing caller keeps its import.
 */
export {
  validatePlannedTargets,
  type CanonicalExercise,
  type PlannedTargets,
} from "@/domain/workouts/planned-targets";

type SetPayload = SetMeasurementCorrection & {
  side?: "both" | "left" | "right";
};

const MEASUREMENT_FIELDS = [
  ["loadKg", "load"],
  ["addedLoadKg", "addedLoad"],
  ["assistedLoadKg", "assistedLoad"],
  ["reps", "reps"],
  ["durationSeconds", "duration"],
  ["distanceM", "distance"],
  ["speedKmh", "speed"],
  ["inclinePct", "incline"],
] as const;

/**
 * Rejects measurements the canonical exercise could never have shown.
 *
 * The wire schema stays wide for forward/offline compatibility. This is the
 * authoritative domain boundary that prevents a crafted payload from turning
 * that storage shape into false workout history.
 *
 * A `null` measurement clears a stored value. It is held to the same field
 * list as a number, so a clear can only touch a cell the exercise shows, and it
 * never counts as a load: a unit needs a load that is actually there.
 */
export function validateSetPayload(
  exercise: CanonicalExercise,
  payload: SetPayload,
): string | null {
  const variant = setVariantFor(exercise);

  for (const [key, field] of MEASUREMENT_FIELDS) {
    if (payload[key] !== undefined && !variantHasField(variant, field)) {
      return `${key} is not valid for a ${variant.kind} exercise.`;
    }
  }

  if (
    payload.bodyweightKg !== undefined &&
    variant.kind !== "bodyweight" &&
    variant.kind !== "assisted"
  ) {
    return `bodyweightKg is not valid for a ${variant.kind} exercise.`;
  }

  const hasRir = payload.rir !== undefined;
  const hasRpe = payload.rpe !== undefined;

  if (
    (hasRir || hasRpe || payload.effortScale !== undefined) &&
    !variantHasField(variant, "effort")
  ) {
    return `Effort is not valid for a ${variant.kind} exercise.`;
  }
  if (hasRir && hasRpe) return "A set cannot record both RIR and RPE.";
  if (hasRir && payload.effortScale !== "rir") {
    return "A RIR value must declare effortScale=rir.";
  }
  if (hasRpe && payload.effortScale !== "rpe") {
    return "A RPE value must declare effortScale=rpe.";
  }
  if (payload.effortScale === "rir" && !hasRir) {
    return "effortScale=rir requires a RIR value.";
  }
  if (payload.effortScale === "rpe" && !hasRpe) {
    return "effortScale=rpe requires a RPE value.";
  }

  const hasLoad =
    payload.loadKg != null ||
    payload.addedLoadKg != null ||
    payload.assistedLoadKg != null;
  if (payload.entryUnit !== undefined && !hasLoad) {
    return "entryUnit requires a load measurement.";
  }

  const side = payload.side ?? "both";
  if (exercise.laterality === "unilateral") {
    if (side === "both") return "A unilateral set must name its left or right side.";
  } else if (side !== "both") {
    return "Only a unilateral exercise may use left or right set rows.";
  }

  return null;
}

/** The exact set-number/side rows the client materializes for a plan row. */
export function expectedPlannedSetRows(
  sets: number | null,
  laterality: string | null,
): { setNumber: number; side: "both" | "left" | "right" }[] {
  const sides = sidesFor(laterality);
  const budget = Math.max(1, Math.floor(MAX_SET_LOGS_PER_EXERCISE / sides.length));
  const count = Math.min(Math.max(sets ?? 1, 1), budget);

  return Array.from({ length: count }, (_unused, index) =>
    sides.map((side) => ({ setNumber: index + 1, side })),
  ).flat();
}
