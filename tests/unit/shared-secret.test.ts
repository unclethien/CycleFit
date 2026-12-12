import { describe, expect, it } from "vitest";

import { matchesSecret } from "@/server/auth/shared-secret";

/**
 * The comparison every operator-held secret goes through: the setup token and
 * the reminder scheduler's bearer token.
 */

const SECRET = "an-operator-secret-of-reasonable-length";

describe("matchesSecret", () => {
  it("accepts the configured secret", () => {
    expect(matchesSecret(SECRET, SECRET)).toBe(true);
  });

  it.each([
    ["a different value of the same length", SECRET.replace(/.$/, "X")],
    ["a prefix", SECRET.slice(0, 10)],
    ["the secret with more after it", `${SECRET}-and-more`],
    ["an empty string", ""],
    ["nothing at all", undefined],
  ])("refuses %s", (_label, presented) => {
    expect(matchesSecret(SECRET, presented)).toBe(false);
  });

  it.each([
    ["nothing", undefined],
    ["an empty string", ""],
    ["any value", SECRET],
  ])("matches nothing while no secret is configured, including %s", (_l, presented) => {
    expect(matchesSecret(undefined, presented)).toBe(false);
  });
});
