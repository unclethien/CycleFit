/**
 * The catalog's two name rules, shared by every importer, the custom-exercise
 * form, the library search and name matching.
 *
 * A slug and a normalized alias have the same shape on purpose: both are the
 * name lowercased, stripped of accents and punctuation, with words joined by a
 * hyphen. Matching is an equality test on that form, never a fuzzy one.
 *
 * Plain-node safe: the import scripts load it as raw source, so it imports
 * nothing.
 */

/** URL-safe identity for an exercise name. */
export function slugify(name: string): string {
  return name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** Match key for `exercise_aliases.normalized_alias`: the slug form of a name. */
export function normalizeAlias(name: string): string {
  return slugify(name);
}
