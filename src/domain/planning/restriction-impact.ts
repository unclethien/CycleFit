import {
  compareCandidates,
  difficultyCeiling,
  isCandidateWithinCeiling,
} from "./candidate-pool";
import type { PlanCandidate, PlannerProfile, PlannerRestriction } from "./contract";
import { variationPenalty } from "./exercise-name-traits";

/**
 * Summarises what each active movement-pattern restriction keeps out of a
 * lifter's plans, computed over the same candidate rows and filters the
 * candidate pool uses.
 *
 * Free-text notes (`movementPatternSlug === null`) filter nothing, so they
 * produce no entries here.
 */

export type RestrictionImpactFilters = {
  experience: PlannerProfile["experience"];
  equipmentSlugs: ReadonlySet<string>;
  restrictions: readonly PlannerRestriction[];
  restrictedExerciseIds: ReadonlySet<string>;
};

export type RestrictionImpactItem = {
  patternSlug: string;
  label: string;
  excludedCount: number;
  exampleNames: string[];
};

const MAX_EXAMPLES = 2;

function compareForExample(a: PlanCandidate, b: PlanCandidate): number {
  const penaltyDiff = variationPenalty(a.name) - variationPenalty(b.name);
  if (penaltyDiff !== 0) return penaltyDiff;
  return compareCandidates(a, b);
}

/**
 * Counts how many otherwise-eligible exercises each restricted movement pattern
 * removes, along with up to two plain example names per pattern.
 */
export function summarizeRestrictionImpact(
  rows: readonly PlanCandidate[],
  filters: RestrictionImpactFilters,
): RestrictionImpactItem[] {
  const activePatterns = new Map<string, string>();
  for (const restriction of filters.restrictions) {
    if (restriction.movementPatternSlug === null) continue;
    if (activePatterns.has(restriction.movementPatternSlug)) continue;
    const label = restriction.description.trim();
    activePatterns.set(
      restriction.movementPatternSlug,
      label === "" ? restriction.movementPatternSlug : label,
    );
  }

  if (activePatterns.size === 0) return [];

  const ceiling = difficultyCeiling(filters.experience);

  // Deduplicate by exerciseId after applying the same equipment, exercise-id
  // and experience filters the candidate pool uses.
  const seen = new Set<string>();
  const byPattern = new Map<string, PlanCandidate[]>();

  for (const row of rows) {
    if (!filters.equipmentSlugs.has(row.equipmentSlug)) continue;
    if (filters.restrictedExerciseIds.has(row.exerciseId)) continue;
    if (!isCandidateWithinCeiling(row, ceiling)) continue;
    if (!activePatterns.has(row.patternSlug)) continue;
    if (seen.has(row.exerciseId)) continue;
    seen.add(row.exerciseId);

    const bucket = byPattern.get(row.patternSlug);
    if (bucket) bucket.push(row);
    else byPattern.set(row.patternSlug, [row]);
  }

  const items: RestrictionImpactItem[] = [];
  for (const [patternSlug, label] of activePatterns) {
    const matched = (byPattern.get(patternSlug) ?? []).sort(compareForExample);
    const exampleNames: string[] = [];
    for (const candidate of matched) {
      if (!exampleNames.includes(candidate.name)) {
        exampleNames.push(candidate.name);
      }
      if (exampleNames.length === MAX_EXAMPLES) break;
    }
    items.push({
      patternSlug,
      label,
      excludedCount: matched.length,
      exampleNames,
    });
  }

  return items;
}

/** Present-tense sentence for a draft plan showing what a restriction keeps out. */
export function formatRestrictionImpactSentence(item: RestrictionImpactItem): string {
  // A restriction can match nothing the lifter could be given today, for
  // example when no exercise of that pattern uses their equipment.
  if (item.excludedCount === 0) {
    return `${item.label} keeps no exercises out of your plans right now.`;
  }
  const noun = item.excludedCount === 1 ? "exercise" : "exercises";
  const base = `${item.label} keeps ${String(item.excludedCount)} ${noun} out of your plans`;

  if (item.exampleNames.length === 0) {
    return `${base}.`;
  }
  if (item.exampleNames.length === 1) {
    return `${base}, including ${item.exampleNames[0]!}.`;
  }
  return `${base}, including ${item.exampleNames[0]!} and ${item.exampleNames[1]!}.`;
}
