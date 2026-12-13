import { describe, expect, it } from "vitest";

import { formatLoginError, formatRegisterError } from "@/features/auth/auth-errors";
import { HttpError } from "@/lib/query/client";

describe("formatLoginError", () => {
  it("maps validation and unauthorized failures to the generic sign-in message", () => {
    expect(
      formatLoginError(new HttpError(400, "Request body failed validation.")),
    ).toBe("Sign-in failed.");
    expect(formatLoginError(new HttpError(401, "Sign-in failed."))).toBe(
      "Sign-in failed.",
    );
    expect(formatLoginError(new HttpError(413, "Request body is too large."))).toBe(
      "Sign-in failed.",
    );
  });

  it("keeps plain rate-limit notices and replaces technical or network failures", () => {
    expect(
      formatLoginError(
        new HttpError(429, "Too many sign-in attempts. Try again shortly."),
      ),
    ).toBe("Too many sign-in attempts. Try again shortly.");
    expect(formatLoginError(new HttpError(500, "Request failed (500)"))).toBe(
      "Could not sign in right now. Try again.",
    );
    expect(formatLoginError(new TypeError("Failed to fetch"))).toBe(
      "Could not sign in right now. Try again.",
    );
  });
});

describe("formatRegisterError", () => {
  it("strips validation boilerplate while keeping specific server refusals", () => {
    expect(
      formatRegisterError(new HttpError(400, "Request body failed validation.")),
    ).toBe("Check your details and try again.");
    expect(formatRegisterError(new HttpError(409, "That username is taken."))).toBe(
      "That username is taken.",
    );
    expect(
      formatRegisterError(new HttpError(403, "Registration requires an invite.")),
    ).toBe("Registration requires an invite.");
    expect(formatRegisterError(new HttpError(503, "Request failed (503)"))).toBe(
      "Could not create your account right now. Try again.",
    );
    expect(formatRegisterError(new Error("offline"))).toBe(
      "Could not create your account right now. Try again.",
    );
  });
});
