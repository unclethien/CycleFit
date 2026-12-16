"use client";

import Link from "next/link";
import type { ComponentProps } from "react";

import { useAccount, useAccountSession } from "@/features/auth/account-provider";
import { useSyncEngine } from "@/features/offline/sync-engine-provider";
import type { AccountState, SessionPayload } from "@/lib/auth/account-state";

/**
 * Only Today and the workout open with no connection (PWA.md §2); every other
 * page lands on the offline page. While this phone cannot reach the server,
 * the ways to those pages say so before they are tapped.
 *
 * Two signals, neither polled, and either is enough: the sync engine's
 * `reachable` (`navigator.onLine` and whether the last write got through) and
 * the account's own session check, which is what Today's status row calls
 * Offline. With the radio on and nothing queued, only the second can notice a
 * server that does not answer. Both can lag the radio, so this only ever
 * marks: nothing is disabled, and a tap still goes, because the connection
 * may be back before the mark is gone.
 */
export function useServerUnreachable(): boolean {
  const syncUnreachable = useSyncEngine().state.reachable === false;
  const accountOffline = isAccountOffline(useAccount(), useAccountSession());
  return syncUnreachable || accountOffline;
}

/**
 * The session check could not reach the server for a known owner. A server
 * that answered "nobody is signed in" is not offline, even though the device
 * still names its last owner.
 */
export function isAccountOffline(
  account: AccountState,
  session: SessionPayload | null,
): boolean {
  return account.status === "offline" && session?.user !== null;
}

/** The words of the mark, for an accessible name that has no room to show them. */
export const NEEDS_CONNECTION = "needs connection";

/**
 * A link to a page that only loads online. While the server is out of reach it
 * carries a small "Needs connection" label inside it, so the link's name says
 * it to a screen reader too.
 */
export function OnlineOnlyLink({ children, ...props }: ComponentProps<typeof Link>) {
  const unreachable = useServerUnreachable();
  return (
    <Link {...props} data-needs-connection={unreachable || undefined}>
      {children}
      {unreachable ? (
        <>
          {" "}
          <span className="nx-needs-connection" data-testid="needs-connection">
            Needs connection
          </span>
        </>
      ) : null}
    </Link>
  );
}
