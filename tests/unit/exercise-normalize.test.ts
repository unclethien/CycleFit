import { describe, expect, it } from "vitest";

import { normalizeAlias, slugify } from "@/lib/exercises/normalize";

/**
 * The catalog's name rules. Slugs and alias keys are matched by equality, so a
 * change here silently stops a remembered import name or a library search from
 * finding the row it found yesterday.
 */

describe("slugify", () => {
  it("produces a stable kebab-case identity", () => {
    expect(slugify("Double Kettlebell Seesaw Overhead Press")).toBe(
      "double-kettlebell-seesaw-overhead-press",
    );
  });

  it("collapses punctuation rather than encoding it", () => {
    expect(slugify("Bench Press (Close-Grip) — 45°")).toBe("bench-press-close-grip-45");
  });

  it("strips accents and trims leading and trailing separators", () => {
    expect(slugify("  Dumbbell Café Curl! ")).toBe("dumbbell-cafe-curl");
  });
});

describe("normalizeAlias", () => {
  it("is the slug form, so a name and its alias meet on one key", () => {
    for (const name of ["Push-Up", "push up", "PUSH  UP"]) {
      expect(normalizeAlias(name)).toBe("push-up");
      expect(normalizeAlias(name)).toBe(slugify(name));
    }
  });
});
