import { describe, expect, it } from "vitest";

import {
  emptyExistingIndex,
  findExisting,
  type ExistingIndex,
} from "@/server/imports/exercise-database/dedupe";

/**
 * The importer must never rewrite an exercise a person wrote by hand.
 *
 * This was latent for as long as the importer was the only writer to
 * `exercises`; it goes live with the create-custom-exercise form. Slug and
 * alias are catalog-wide uniqueness constraints, so a collision has to be
 * *detected* to be reported — what changes is the verdict, not the visibility.
 */

const IMPORTED = "00000000-0000-0000-0000-0000000000aa";
const AUTHORED = "00000000-0000-0000-0000-0000000000bb";

function indexWith(overrides: Partial<ExistingIndex>): ExistingIndex {
  return { ...emptyExistingIndex(), ...overrides };
}

describe("findExisting", () => {
  it("reports a new exercise when nothing matches", () => {
    const result = findExisting(emptyExistingIndex(), {
      normalizedAlias: "bench press",
      slug: "bench-press",
    });

    expect(result.outcome).toBe("new");
  });

  it("matches a previously imported exercise by slug", () => {
    const index = indexWith({ bySlug: new Map([["bench-press", IMPORTED]]) });

    expect(
      findExisting(index, { normalizedAlias: "bench press", slug: "bench-press" }),
    ).toEqual({
      outcome: "match",
      exerciseId: IMPORTED,
      kind: "slug",
    });
  });

  it("refuses to claim a hand-authored exercise that collides by slug", () => {
    const index = indexWith({
      bySlug: new Map([["bench-press", AUTHORED]]),
      userAuthored: new Set([AUTHORED]),
    });

    expect(
      findExisting(index, { normalizedAlias: "bench press", slug: "bench-press" }),
    ).toEqual({
      outcome: "conflict",
      exerciseId: AUTHORED,
      kind: "slug",
    });
  });

  it("refuses to claim a hand-authored exercise that collides by alias", () => {
    const index = indexWith({
      byNormalizedAlias: new Map([["bench press", AUTHORED]]),
      userAuthored: new Set([AUTHORED]),
    });

    expect(
      findExisting(index, { normalizedAlias: "bench press", slug: "bench-press" }),
    ).toEqual({
      outcome: "conflict",
      exerciseId: AUTHORED,
      kind: "alias",
    });
  });

  it("still matches on this source's own external reference", () => {
    // These rows exist only because a previous run of this source created
    // them, so they cannot be a conflict and must stay idempotent.
    const index = indexWith({
      byExternalId: new Map([["bench press", IMPORTED]]),
      bySlug: new Map([["bench-press", IMPORTED]]),
    });

    expect(
      findExisting(index, { normalizedAlias: "bench press", slug: "bench-press" }),
    ).toEqual({
      outcome: "match",
      exerciseId: IMPORTED,
      kind: "external_reference",
    });
  });

  it("prefers the external reference over a colliding hand-authored slug", () => {
    // The importer owns this exercise; a same-named authored row must not
    // stop the re-import of a row that is genuinely its own.
    const index = indexWith({
      byExternalId: new Map([["bench press", IMPORTED]]),
      bySlug: new Map([["bench-press", AUTHORED]]),
      userAuthored: new Set([AUTHORED]),
    });

    expect(
      findExisting(index, { normalizedAlias: "bench press", slug: "bench-press" }),
    ).toEqual({
      outcome: "match",
      exerciseId: IMPORTED,
      kind: "external_reference",
    });
  });
});
