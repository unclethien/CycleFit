import { describe, expect, it } from "vitest";

import {
  exercisePreferenceUpdateSchema,
  mergePreferenceFlags,
} from "@/lib/exercises/preference";

/**
 * What a press on "Favourite" or "Not for me" is allowed to mean.
 *
 * The two flags are one three-state answer, so the two things worth pinning are
 * that no body can claim both states at once and that a press only ever changes
 * the flag it names — releasing a favourite must not quietly un-dislike an
 * exercise the screen never asked about, because the review reads `disliked` as
 * grounds for rotating a lift out of the plan.
 */

function parse(body: unknown) {
  return exercisePreferenceUpdateSchema.safeParse(body);
}

describe("the exercise preference update body", () => {
  it("accepts a press on either flag, in either direction", () => {
    for (const body of [
      { favorite: true },
      { favorite: false },
      { disliked: true },
      { disliked: false },
      { favorite: true, disliked: false },
      { favorite: false, disliked: true },
    ]) {
      expect(parse(body).success).toBe(true);
    }
  });

  it("refuses a body that asks for no change", () => {
    expect(parse({}).success).toBe(false);
  });

  it("refuses an exercise the user both loves and refuses", () => {
    expect(parse({ favorite: true, disliked: true }).success).toBe(false);
  });

  it("refuses anything but the two flags", () => {
    expect(parse({ favorite: true, exerciseId: "x" }).success).toBe(false);
    expect(parse({ favorite: "yes" }).success).toBe(false);
    expect(parse(null).success).toBe(false);
  });
});

describe("merging a press into the stored flags", () => {
  const none = { favorite: false, disliked: false };

  it("sets the flag the user pressed", () => {
    expect(mergePreferenceFlags(none, { favorite: true })).toEqual({
      favorite: true,
      disliked: false,
    });
    expect(mergePreferenceFlags(none, { disliked: true })).toEqual({
      favorite: false,
      disliked: true,
    });
  });

  it("clears the opposite flag, because the answer has three states", () => {
    expect(
      mergePreferenceFlags({ favorite: false, disliked: true }, { favorite: true }),
    ).toEqual({ favorite: true, disliked: false });
    expect(
      mergePreferenceFlags({ favorite: true, disliked: false }, { disliked: true }),
    ).toEqual({ favorite: false, disliked: true });
  });

  it("leaves the other flag alone when a press releases one", () => {
    // "No longer a favourite" says nothing about dislike, and the review would
    // read an invented dislike as grounds to rotate the exercise out.
    expect(
      mergePreferenceFlags({ favorite: true, disliked: false }, { favorite: false }),
    ).toEqual(none);
    expect(
      mergePreferenceFlags({ favorite: false, disliked: true }, { disliked: false }),
    ).toEqual(none);
  });

  it("takes a two-field body at its word", () => {
    expect(
      mergePreferenceFlags(
        { favorite: true, disliked: false },
        { favorite: false, disliked: true },
      ),
    ).toEqual({ favorite: false, disliked: true });
  });
});
