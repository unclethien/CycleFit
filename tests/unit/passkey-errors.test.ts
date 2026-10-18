import { describe, expect, it } from "vitest";

import { describePasskeyError } from "@/features/auth/passkey-errors";
import { HttpError } from "@/lib/query/client";

/**
 * What a person reads when a passkey step fails. The server's own refusals are
 * fixed sentences written to be shown; everything else is browser or
 * authenticator text that names internals, so it is replaced by one sentence.
 */

function named(name: string, message: string): Error {
  const error = new Error(message);
  error.name = name;
  return error;
}

describe("describePasskeyError", () => {
  it("shows the server's sentence as it is", () => {
    expect(
      describePasskeyError(new HttpError(400, "That passkey could not be added.")),
    ).toBe("That passkey could not be added.");
  });

  it("explains a dismissed prompt and points at the domain setting", () => {
    expect(describePasskeyError(named("NotAllowedError", "x"))).toContain(
      "PASSKEY_RP_ID",
    );
  });

  it("explains a passkey the device already holds", () => {
    expect(describePasskeyError(named("InvalidStateError", "x"))).toContain(
      "already has a passkey",
    );
  });

  it("does not echo anything else the platform says", () => {
    const text = describePasskeyError(
      named("SecurityError", "The relying party ID is not a registrable domain suffix"),
    );

    expect(text).not.toContain("relying party");
    expect(text).toBe("Something went wrong with the passkey. Try again.");
    expect(describePasskeyError("a string")).toBe(text);
    expect(describePasskeyError(null)).toBe(text);
  });
});
