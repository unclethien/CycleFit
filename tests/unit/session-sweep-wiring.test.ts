import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Guards the opportunistic sweeps against becoming dead code.
 *
 * `sweepExpiredSessions` was defined and documented as "cheap enough to run
 * opportunistically from auth routes" and then never called, so the sessions
 * table grew for the life of the instance. A docstring is not a caller, and
 * nothing else in the suite would notice: expired rows are filtered out of
 * reads by predicate, so the behaviour looks correct while the table does not.
 *
 * Asserted against the source because "has a caller" is a property of the
 * wiring, not of either function — the same reason the compose project-name
 * guard reads its files.
 */

const OPTIONS_ROUTE = "src/app/api/auth/webauthn/options/route.ts";
const SESSION_MODULE = "src/server/auth/session.ts";

function source(file: string): string {
  return readFileSync(file, "utf8");
}

describe("opportunistic sweeps", () => {
  it("still exists to be called", () => {
    // Deleting it and dropping the claim from the docstring is a legitimate
    // resolution too — but then this guard should go with it, deliberately.
    expect(source(SESSION_MODULE)).toContain(
      "export async function sweepExpiredSessions",
    );
  });

  it("is called from the auth options route", () => {
    const route = source(OPTIONS_ROUTE);

    expect(route).toContain("sweepExpiredSessions");
    expect(route).toMatch(/await\s+sweepExpiredSessions\(\)/);
  });

  it("still sweeps challenges there too", () => {
    // The session sweep was added beside this one; neither should displace the
    // other, and the challenge sweep is the one with a live correctness role.
    expect(source(OPTIONS_ROUTE)).toMatch(/await\s+sweepExpiredChallenges\(\)/);
  });
});
