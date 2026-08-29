import { describe, expect, it } from "vitest";

import { readUserIdCookie, USER_COOKIE_NAME } from "@/lib/auth/user-cookie";

/** The one value an offline cold start has to be able to read. */

describe("readUserIdCookie", () => {
  it("is the name the server writes", () => {
    // The server imports this very constant, so there is one name, not two
    // that have to be kept in agreement.
    expect(USER_COOKIE_NAME).toBe("cyclefit_user");
  });

  it("finds the id among other cookies", () => {
    expect(
      readUserIdCookie("cyclefit_session=opaque; cyclefit_user=abc-123; other=x"),
    ).toBe("abc-123");
  });

  it("finds it when it is the only cookie", () => {
    expect(readUserIdCookie("cyclefit_user=abc-123")).toBe("abc-123");
  });

  it("finds it when it comes first", () => {
    expect(readUserIdCookie("cyclefit_user=abc-123; cyclefit_session=opaque")).toBe(
      "abc-123",
    );
  });

  it("returns null when there is no cookie at all", () => {
    expect(readUserIdCookie("")).toBeNull();
  });

  it("returns null when the user cookie is absent", () => {
    expect(readUserIdCookie("cyclefit_session=opaque; other=x")).toBeNull();
  });

  it("treats a cleared cookie as absent rather than as an empty id", () => {
    // An empty value would otherwise name the database `cyclefit-offline-`,
    // which is a real database that is nobody's queue.
    expect(readUserIdCookie("cyclefit_user=")).toBeNull();
  });

  it("does not match a cookie whose name merely ends with the same text", () => {
    expect(readUserIdCookie("not_cyclefit_user=wrong")).toBeNull();
  });

  it("decodes a percent-encoded value", () => {
    expect(readUserIdCookie("cyclefit_user=a%20b")).toBe("a b");
  });
});
