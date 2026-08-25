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

/**
 * What a lookup can conclude about a parsed row.
 *
 * `conflict` exists because "already present" and "may be overwritten" are not
 * the same question. A row can collide with an exercise a person wrote by hand,
 * and the importer must not treat that as its own to rewrite.
 */
export type ExistingLookup =
  | { outcome: "new" }
  | { outcome: "match"; exerciseId: string; kind: MatchKind }
  | { outcome: "conflict"; exerciseId: string; kind: MatchKind };

/**
 * Lookup tables for "does this exercise already exist", loaded once per run.
 * Order of consultation is the documented matching order.
 */
export type ExistingIndex = {
  /** external_id (normalized name) → exercise id, for this source only. */
  byExternalId: Map<string, string>;
  bySlug: Map<string, string>;
  byNormalizedAlias: Map<string, string>;
  /**
   * Exercises a person authored (`created_by` is set), which the importer owns
   * none of. Slug and alias are catalog-wide uniqueness constraints, so these
   * rows must stay visible to the lookup — the collision has to be *detected*
   * to be reported. What changes is the verdict, not the visibility.
   */
  userAuthored: Set<string>;
};

export function emptyExistingIndex(): ExistingIndex {
  return {
    byExternalId: new Map(),
    bySlug: new Map(),
    byNormalizedAlias: new Map(),
    userAuthored: new Set(),
  };
}

/**
 * Matching order: this source's own reference, then slug, then any alias.
 *
 * A hit on an exercise the importer does not own is a conflict rather than a
 * match. Without that distinction an import silently rewrites a hand-authored
 * exercise whose name happens to collide — latent while the importer was the
 * only writer to `exercises`, live the moment the custom-exercise form ships.
 *
 * The external-reference path cannot conflict: those rows exist only because a
 * previous run of THIS source created them.
 */
export function findExisting(
  index: ExistingIndex,
  keys: { normalizedAlias: string; slug: string },
): ExistingLookup {
  const byExternal = index.byExternalId.get(keys.normalizedAlias);
  if (byExternal !== undefined) {
    return { outcome: "match", exerciseId: byExternal, kind: "external_reference" };
  }

  const bySlug = index.bySlug.get(keys.slug);
  if (bySlug !== undefined) return classify(index, bySlug, "slug");

  const byAlias = index.byNormalizedAlias.get(keys.normalizedAlias);
  if (byAlias !== undefined) return classify(index, byAlias, "alias");

  return { outcome: "new" };
}

function classify(
  index: ExistingIndex,
  exerciseId: string,
  kind: MatchKind,
): ExistingLookup {
  return index.userAuthored.has(exerciseId)
    ? { outcome: "conflict", exerciseId, kind }
    : { outcome: "match", exerciseId, kind };
}

/** The warning attached to a row that collides with a hand-authored exercise. */
export function conflictWarning(kind: MatchKind, value: string): ImportWarning {
  return {
    field: kind === "slug" ? "slug" : "name",
    message:
      `Matches an exercise created in the app (by ${kind}); ` +
      "left untouched. Rename either one to import this row.",
    value,
  };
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
