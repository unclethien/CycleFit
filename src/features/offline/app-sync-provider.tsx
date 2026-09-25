"use client";

import type { ReactNode } from "react";

import { useAccount } from "@/features/auth/account-provider";
import { SyncEngineProvider } from "@/features/offline/sync-engine-provider";

/**
 * The app's single sync-engine mount.
 *
 * `SyncEngine.start()` is not reference-counted: a second provider's cleanup
 * calls `stop()` on the shared singleton, so the whole `(app)` tree gets one
 * provider, in the layout, rather than one per screen.
 *
 * The queue's owner is the document's account (src/lib/auth/account-state.ts),
 * the one owner every screen follows. It includes an owner known only on this
 * device — the companion cookie's, before the server has answered or when it
 * cannot — because the queue is one IndexedDB database per user and the
 * scenario this exists for is a force-quit into airplane mode, where the
 * session endpoint cannot answer. An owner change remounts everything under
 * the account provider, this included, so the engine follows it without any
 * reset here; the one swap lives in `getSyncEngine`.
 *
 * No owner means no queue to open — signed out, or between two owners — and
 * the children render without a provider: `useSyncEngine()` hands them a null
 * engine. The server render and hydration have no owner either, so the static
 * shells need no cookie.
 */
export function AppSyncProvider({ children }: { children: ReactNode }) {
  const { ownerId } = useAccount();

  if (ownerId === null) return <>{children}</>;

  return <SyncEngineProvider userId={ownerId}>{children}</SyncEngineProvider>;
}
