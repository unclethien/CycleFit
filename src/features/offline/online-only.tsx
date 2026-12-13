"use client";

import Link from "next/link";
import type { ComponentProps } from "react";

import { useSyncEngine } from "@/features/offline/sync-engine-provider";

/**
 * Only Today and the workout open with no connection (PWA.md §2); every other
 * page lands on the offline page. While this phone cannot reach the server,
 * the ways to those pages say so before they are tapped.
 *
 * The signal is the sync engine's own `reachable`, which folds
 * `navigator.onLine` with whether the server last answered. It can lag the
 * radio in either direction, so it only ever marks: nothing is disabled, and a
 * tap still goes, because the connection may be back before the mark is gone.
 */
export function useServerUnreachable(): boolean {
  return useSyncEngine().state.reachable === false;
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
