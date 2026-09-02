import "server-only";

import { setVariantFor, sidesFor, variantHasField } from "@/lib/workouts/modality";
import {
  MAX_SET_LOGS_PER_EXERCISE,
  type SetMeasurements,
} from "@/lib/workouts/operations";

export type CanonicalExercise = {
  modality: string;
  laterality: string | null;
  targetAssistedLoadKg?: string | null;
};

type SetPayload = SetMeasurements & {
  side?: "both" | "left" | "right";
};

type PlannedTargets = {
  repMin: number | null;
  repMax: number | null;
  targetLoadKg: string | null;
  targetAssistedLoadKg: string | null;
  targetRir: number | null;
  targetRpe: string | null;
  targetDurationSeconds: number | null;
  targetDistanceM: string | null;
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
    payload.loadKg !== undefined ||
    payload.addedLoadKg !== undefined ||
    payload.assistedLoadKg !== undefined;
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
