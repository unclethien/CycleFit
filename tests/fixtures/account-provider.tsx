import { useState, type ReactNode } from "react";

import {
  AccountProvider,
  documentAccountCoordinator,
  type AccountProviderDeps,
} from "@/features/auth/account-provider";
import type { AccountCoordinator, SessionOutcome } from "@/lib/auth/account-state";
import { readUserIdCookie } from "@/lib/auth/user-cookie";

/**
 * The real account provider for a screen suite, with only the session request
 * and the document replacement stood in for.
 *
 * Screens read their owner from `useAccount()` and nowhere else, so a suite
 * that renders one needs the provider above it. The owner is the companion
 * cookie, as in the app: a suite that sets `cyclefit_user` renders for that
 * account, or `accountWrapper(owner)` names one outright. The server's answer
 * is that owner, signed in, unless the suite says otherwise with `answerSession` — an unreachable server for an
 * offline cold start, nobody for a revoked session, a named user for a
 * greeting.
 *
 * The provider keeps its own query client per account; a suite's own
 * `QueryClientProvider` rendered inside it still wins for the screen, so a
 * suite's seeded cache keeps working unchanged.
 *
 * A document replacement is a navigation jsdom cannot perform. One the suite
 * did not ask for is a failure — the screen under test changed accounts — so it
 * throws unless `allowDocumentReplacement()` was called; every replacement is
 * recorded in `documentReplacements()` either way.
 */

type SessionAnswer = "owner" | SessionOutcome | (() => Promise<SessionOutcome>);

let answer: SessionAnswer = "owner";
let replacementAllowed = false;
const replacements: string[] = [];

function userNamed(id: string) {
  return { id, username: id, displayName: id, isAdmin: false };
}

function depsFor(owner: string | null | undefined): AccountProviderDeps {
  const readOwnerHint = () => (owner === undefined ? readUserIdCookie() : owner);
  return {
    readOwnerHint,
    fetchSession: async () => {
      if (typeof answer === "function") return answer();
      if (answer !== "owner") return answer;
      const id = readOwnerHint();
      return { kind: "session", user: id === null ? null : userNamed(id) };
    },
    reload: (destination) => {
      replacements.push(destination);
      if (!replacementAllowed) {
        throw new Error(`Unexpected document replacement to ${destination}`);
      }
    },
  };
}

/**
 * Renders `children` under the real account provider; see the file comment.
 * Without `owner`, the device's owner is the companion cookie.
 */
export function TestAccountProvider({
  children,
  owner,
}: {
  children: ReactNode;
  owner?: string | null;
}) {
  const [deps] = useState(() => depsFor(owner));
  return <AccountProvider deps={deps}>{children}</AccountProvider>;
}

/** A `render` wrapper for a device whose owner is `owner`, whatever the cookie says. */
export function accountWrapper(owner: string | null) {
  return function AccountWrapper({ children }: { children: ReactNode }) {
    return <TestAccountProvider owner={owner}>{children}</TestAccountProvider>;
  };
}

/** What the session endpoint answers from now on; "owner" restores the default. */
export function answerSession(next: SessionAnswer): void {
  answer = next;
}

/** A signed-in answer naming `id`. */
export function signedInAs(id: string): SessionOutcome {
  return { kind: "session", user: userNamed(id) };
}

export function allowDocumentReplacement(): void {
  replacementAllowed = true;
}

export function documentReplacements(): readonly string[] {
  return [...replacements];
}

/** The mounted provider's coordinator; throws when none is mounted. */
export function testAccountCoordinator(): AccountCoordinator {
  const coordinator = documentAccountCoordinator();
  if (coordinator === null) throw new Error("No account provider is mounted.");
  return coordinator;
}

/** Back to the defaults, for `afterEach`. */
export function resetTestAccount(): void {
  answer = "owner";
  replacementAllowed = false;
  replacements.length = 0;
}
