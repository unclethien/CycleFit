import { describe, expect, it } from "vitest";

import { TEMPLATE_PATTERN_SLUGS } from "@/domain/planning/pattern-slugs";
import { PATTERN_VOCABULARY } from "@/server/imports/opengym/taxonomy";
import {
  CATALOG_MOVEMENT_PATTERN_SLUGS,
  MOVEMENT_PATTERN_PLAIN_NAMES,
  RESTRICTION_EXAMPLES,
  formatPatternOption,
  plainPatternName,
} from "@/lib/onboarding/restrictions";

describe("restriction examples and plain pattern names", () => {
  it("maps every example only to movement pattern slugs that exist in the catalog", () => {
    const knownCatalog = new Set<string>(CATALOG_MOVEMENT_PATTERN_SLUGS);

    expect(RESTRICTION_EXAMPLES.length).toBeGreaterThan(0);
    for (const example of RESTRICTION_EXAMPLES) {
      expect(example.patternSlugs.length).toBeGreaterThan(0);
      for (const slug of example.patternSlugs) {
        expect(knownCatalog.has(slug), `${example.id} -> ${slug}`).toBe(true);
        // Every example also targets a pattern the planner actually schedules around.
        expect(slug in TEMPLATE_PATTERN_SLUGS, `${example.id} -> ${slug}`).toBe(true);
      }
    }
  });

  it("defines plain names only for real catalog pattern slugs", () => {
    const knownCatalog = new Set<string>(CATALOG_MOVEMENT_PATTERN_SLUGS);

    for (const slug of Object.keys(MOVEMENT_PATTERN_PLAIN_NAMES)) {
      expect(knownCatalog.has(slug), `plain name for unknown slug ${slug}`).toBe(true);
    }
  });

  it("knows every pattern the openGym mapping files exercises under", () => {
    const knownCatalog = new Set<string>(CATALOG_MOVEMENT_PATTERN_SLUGS);

    for (const slug of Object.keys(PATTERN_VOCABULARY)) {
      expect(knownCatalog.has(slug), slug).toBe(true);
    }
  });

  it("names leg curls in plain words in the picker", () => {
    expect(formatPatternOption({ slug: "knee-flexion", name: "Knee Flexion" })).toEqual(
      {
        primary: "Leg curls",
        secondary: "Knee Flexion",
      },
    );
  });

  it("puts the plain name first and the biomechanics term second when both exist", () => {
    expect(
      formatPatternOption({ slug: "vertical-push", name: "Vertical Push" }),
    ).toEqual({
      primary: "Overhead pressing",
      secondary: "Vertical Push",
    });

    expect(
      formatPatternOption({ slug: "knee-dominant", name: "Knee Dominant" }),
    ).toEqual({
      primary: "Deep knee bending (squats & lunges)",
      secondary: "Knee Dominant",
    });
  });

  it("omits the secondary label when the plain name matches the catalog name", () => {
    expect(formatPatternOption({ slug: "other", name: "Other" })).toEqual({
      primary: "Other",
      secondary: null,
    });

    expect(
      formatPatternOption({
        slug: "shoulder-external-rotation",
        name: "Shoulder External Rotation",
      }),
    ).toEqual({
      primary: "Shoulder External Rotation",
      secondary: null,
    });
  });

  it("falls back to the catalog name or slug for an unfamiliar pattern", () => {
    expect(plainPatternName("custom-pattern", "Custom Pattern")).toBe("Custom Pattern");
    expect(plainPatternName("vertical-push", "Vertical Push")).toBe(
      "Overhead pressing",
    );
  });
});
