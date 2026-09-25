"use client";

import type { ReactNode } from "react";

import { AccountLocalStateReset } from "@/features/auth/account-local-state-reset";
import { AccountProvider } from "@/features/auth/account-provider";

/**
 * Client providers mounted once in the root layout.
 *
 * The query cache lives inside the account provider rather than beside it: the
 * browser has one QueryClient per (account, authentication epoch), never one
 * for the whole document, and every server render builds its own. Sharing a
 * cache across accounts, or across server requests, is how one user's data
 * reaches another's screen.
 *
 * The module stores beside the cache — sheets, the toast, the coach panel, the
 * painted theme — are emptied by `AccountLocalStateReset` whenever the owner
 * changes, for the same reason.
 */
export function Providers({ children }: { children: ReactNode }) {
  return (
    <AccountProvider>
      <AccountLocalStateReset />
      {children}
    </AccountProvider>
  );
}
