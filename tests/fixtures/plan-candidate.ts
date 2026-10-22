import type { PlanCandidate } from "@/domain/planning/contract";

/**
 * A candidate for a test that cares about a name, a pattern and the muscles it
 * works, with every other field a plain strength exercise would carry.
 *
 * `targetMuscles` is the only optional contract field a coverage test reads, so
 * it is the one builders pass explicitly; leaving it off builds the exercise a
 * pre-existing fixture literal describes.
 */
let counter = 0;

export function planCandidate(
  name: string,
  patternSlug: string,
  overrides: Partial<PlanCandidate> = {},
): PlanCandidate {
  counter += 1;
  return {
    exerciseId: `00000000-0000-4000-a000-${String(counter).padStart(12, "0")}`,
    name,
    modality: "strength",
    laterality: "bilateral",
    difficulty: "beginner",
    patternSlug,
    equipmentSlug: "barbell",
    ...overrides,
  };
}

/** A lookup over a list of candidates, the shape the coverage functions take. */
export function lookupOf(candidates: readonly PlanCandidate[]) {
  const byId = new Map(
    candidates.map((candidate) => [candidate.exerciseId, candidate]),
  );
  return (exerciseId: string) => byId.get(exerciseId);
}
