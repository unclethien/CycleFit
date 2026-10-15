import { setVariantFor, variantHasField } from "@/lib/workouts/modality";

import type { PlanCandidate, PlanDraftExercise, PlannerProfile } from "./contract";

/**
 * How one exercise is prescribed when the app, not a model, writes it.
 *
 * The template writes every row of its days this way, and the budget fill
 * writes the one accessory it may add to a short day the same way, so an
 * added row reads like the rows around it.
 */

/** The role a slot plays in its day, which decides its sets, reps and rest. */
export type SlotKind = "main" | "accessory" | "superset" | "circuit";

/** The opening lifts' reps, set by set: lighter and longer first, heavier after. */
export const PYRAMID_REPS = [15, 12, 10, 10] as const;

/** Rest after an opening lift, by experience: heavier work needs longer. */
function mainRestSeconds(experience: PlannerProfile["experience"]): number {
  return experience === "advanced" ? 120 : 90;
}

/** Sets for an accessory, and rounds for a superset or circuit. */
function accessorySets(experience: PlannerProfile["experience"]): number {
  return experience === "beginner" ? 3 : 4;
}

export const ACCESSORY_REST_SECONDS = 60;
export const GROUP_REST_SECONDS = 60;
const CIRCUIT_ROUNDS = 3;

/**
 * How a modality progresses, per DATA_MODEL.md's strategy enum.
 *
 * A held position progresses by time and a bodyweight movement by reps; only a
 * loaded lift can add weight, and a first cycle has no weight to add from, so
 * it gets double progression — reps to the top of the range, then load.
 */
function progressionFor(modality: string): string {
  if (modality === "isometric") return "time_progression";
  if (modality === "bodyweight") return "repetition_progression";
  if (modality === "cardio" || modality === "distance") return "time_progression";
  return "double_progression";
}

/**
 * One planned exercise, prescribing only the fields its modality can record.
 *
 * Returns null for a candidate whose variant records neither reps nor duration
 * — nothing meaningful could be written for it, and gate 7 would reject
 * whatever was guessed.
 *
 * An opening lift that records reps is the pyramid: four sets of 15, 12, 10
 * and 10. Varying set targets cannot be progressed by one repeated target, so
 * the planned-set rules require `manual` progression for it; the user adds the
 * weight set by set, as the explanation says.
 */
export function planExercise(
  candidate: PlanCandidate,
  profile: PlannerProfile,
  kind: SlotKind,
): PlanDraftExercise | null {
  const variant = setVariantFor({ modality: candidate.modality });

  const repBased = variantHasField(variant, "reps");
  const timeBased = !repBased && variantHasField(variant, "duration");
  if (!repBased && !timeBased) return null;

  // A timed variant has no effort field at all, so an RIR on a plank is a
  // number nothing can log — gate 7's job, avoided here rather than tripped.
  const effort = variantHasField(variant, "effort");
  const grouped = kind === "superset" || kind === "circuit";
  const pyramid = kind === "main" && repBased;

  const sets =
    kind === "main"
      ? PYRAMID_REPS.length
      : kind === "circuit"
        ? CIRCUIT_ROUNDS
        : accessorySets(profile.experience);
  const [repMin, repMax] = kind === "circuit" ? [15, 20] : [10, 15];
  const holdSeconds = profile.experience === "beginner" ? 30 : 45;

  return {
    exerciseId: candidate.exerciseId,
    allowedActionId: null,
    sets,
    repMin: repBased ? repMin : null,
    repMax: repBased ? repMax : null,
    targetDurationSeconds: repBased ? null : holdSeconds,
    // One scale for everyone now: the taps save a RIR, so a plan never targets RPE.
    targetRir: effort ? 2 : null,
    targetRpe: null,
    // Members of a group rest only after the round; the group carries that rest.
    restSeconds: grouped
      ? 0
      : kind === "main"
        ? mainRestSeconds(profile.experience)
        : ACCESSORY_REST_SECONDS,
    plannedSets: pyramid
      ? {
          version: 1,
          items: PYRAMID_REPS.map((reps, index) => ({
            setNumber: index + 1,
            role: "working" as const,
            reps,
            durationSeconds: null,
            tempo: null,
          })),
        }
      : null,
    progressionStrategy: pyramid ? "manual" : progressionFor(candidate.modality),
    sourceType: "established",
    explanation: explain(candidate, kind, repBased),
  };
}

function explain(candidate: PlanCandidate, kind: SlotKind, repBased: boolean): string {
  if (kind === "main" && repBased) {
    return `Main lift: ${candidate.name}. 15, 12, 10, 10 reps, adding weight each set.`;
  }
  const measure = repBased ? "in the prescribed rep range" : "held for the target time";
  if (kind === "superset")
    return `Superset: ${candidate.name}, back to back with its partner, ${measure}.`;
  if (kind === "circuit")
    return `Core circuit: ${candidate.name}, ${measure}, one move after another.`;
  return `Follows the main lifts: ${candidate.name}, ${measure}.`;
}
