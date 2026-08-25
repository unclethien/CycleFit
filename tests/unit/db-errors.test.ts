import { describe, expect, it } from "vitest";

import { isUniqueViolation } from "@/server/db/errors";

/**
 * The wrapping is the whole point.
 *
 * Drizzle raises `DrizzleQueryError`, which has no `code` of its own and keeps
 * the driver's `DatabaseError` on `cause`. A predicate that inspects only the
 * top-level object matches nothing, so the caller's handled case never runs and
 * the duplicate escapes as a raw 500 — the exact bug the guard exists to stop.
 * That version passed a hand-written test against a bare `{ code }` object.
 */

/** The shape drizzle actually throws, reproduced from a live duplicate insert. */
function drizzleWrapped(code: string): Error {
  const driverError = Object.assign(new Error("duplicate key value"), { code });
  return Object.assign(new Error("Failed query"), { cause: driverError });
}

describe("isUniqueViolation", () => {
  it("sees through drizzle's wrapper to the driver's SQLSTATE", () => {
    expect(isUniqueViolation(drizzleWrapped("23505"))).toBe(true);
  });

  it("matches a bare driver error too", () => {
    expect(isUniqueViolation(Object.assign(new Error("dup"), { code: "23505" }))).toBe(
      true,
    );
  });

  it("does not match a different constraint failure", () => {
    // 23503 is a foreign-key violation: a real fault the caller must not
    // swallow as "already registered".
    expect(isUniqueViolation(drizzleWrapped("23503"))).toBe(false);
  });

  it("does not match an ordinary error", () => {
    expect(isUniqueViolation(new Error("boom"))).toBe(false);
    expect(isUniqueViolation(null)).toBe(false);
    expect(isUniqueViolation(undefined)).toBe(false);
    expect(isUniqueViolation("23505")).toBe(false);
  });

  it("terminates on a cyclic cause chain", () => {
    const cyclic: { code: string; cause?: unknown } = { code: "23503" };
    cyclic.cause = cyclic;

    expect(isUniqueViolation(cyclic)).toBe(false);
  });
});
