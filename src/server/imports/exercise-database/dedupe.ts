import type { ImportWarning } from "./normalize.ts";
import type { ParsedRow } from "./parser.ts";

/**
 * Duplicate resolution (docs/EXERCISE_IMPORT.md "Dedupe strategy").
 *
 * v2.9 contains real duplicate-name rows. Two shapes matter and are handled
 * differently, because they mean different things: a byte-identical repeat is a
 * data-entry slip in the source, while a repeat that disagrees on a field is an
 * unresolved conflict a human may want to look at.
 *
 * Policy for both: first occurrence by source row number wins. Nothing is
 * silently lost — the skipped row's verbatim data is still stored.
 */

export type MatchKind = "external_reference" | "slug" | "alias";

export type ExistingMatch = {
  exerciseId: string;
  kind: MatchKind;
};

/**
 * Lookup tables for "does this exercise already exist", loaded once per run.
 * Order of consultation is the documented matching order.
 */
export type ExistingIndex = {
  /** external_id (normalized name) → exercise id, for this source only. */
  byExternalId: Map<string, string>;
  bySlug: Map<string, string>;
  byNormalizedAlias: Map<string, string>;
};

export function emptyExistingIndex(): ExistingIndex {
  return {
    byExternalId: new Map(),
    bySlug: new Map(),
    byNormalizedAlias: new Map(),
  };
}

/**
 * Matching order: this source's own reference, then slug, then any alias.
 * Returns null when the exercise is new.
 */
export function findExisting(
  index: ExistingIndex,
  keys: { normalizedAlias: string; slug: string },
): ExistingMatch | null {
  const byExternal = index.byExternalId.get(keys.normalizedAlias);
  if (byExternal !== undefined) {
    return { exerciseId: byExternal, kind: "external_reference" };
  }

  const bySlug = index.bySlug.get(keys.slug);
  if (bySlug !== undefined) return { exerciseId: bySlug, kind: "slug" };

  const byAlias = index.byNormalizedAlias.get(keys.normalizedAlias);
  if (byAlias !== undefined) return { exerciseId: byAlias, kind: "alias" };

  return null;
}

/**
 * Source headers that differ between two rows sharing a name.
 *
 * Compares the verbatim row rather than the normalized shape: normalization
 * collapses distinctions (both `"Unsorted*"` and blank become null), and a
 * reviewer reconciling a conflict wants to see what the spreadsheet actually
 * says, not what the importer made of it.
 */
export function findDivergentFields(first: ParsedRow, second: ParsedRow): string[] {
  const headers = new Set([...Object.keys(first.raw), ...Object.keys(second.raw)]);
  const divergent: string[] = [];

  for (const header of headers) {
    if ((first.raw[header] ?? null) !== (second.raw[header] ?? null)) {
      divergent.push(header);
    }
  }

  return divergent.sort();
}

/**
 * The warning attached to a within-run duplicate.
 *
 * An identical repeat says so plainly; a divergent one names the exact fields,
 * which is the whole point of not just dropping it.
 */
export function duplicateWarning(
  first: ParsedRow,
  second: ParsedRow,
): ImportWarning {
  const divergent = findDivergentFields(first, second);

  if (divergent.length === 0) {
    return {
      field: "name",
      message: `Identical duplicate of source row ${String(first.sourceRowNumber)}; skipped`,
      value: second.values.name,
    };
  }

  return {
    field: "name",
    message:
      `Duplicate name of source row ${String(first.sourceRowNumber)} but differs in: ` +
      `${divergent.join(", ")}. First occurrence kept; reconcile by hand if the difference matters.`,
    value: second.values.name,
  };
}
