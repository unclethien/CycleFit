"use client";

import type { ReactNode } from "react";
import { useSyncExternalStore } from "react";

import { readUserIdCookie } from "@/lib/auth/user-cookie";
import { SyncEngineProvider } from "@/features/offline/sync-engine-provider";

/**
 * The app's single sync-engine mount.
 *
 * `SyncEngine.start()` is not reference-counted: a second provider's cleanup
 * calls `stop()` on the shared singleton, so the whole `(app)` tree gets one
 * provider, in the layout, rather than one per screen.
 *
 * The id comes from the companion cookie rather than `/api/auth/session`,
 * because the queue is one IndexedDB database per user and the scenario this
 * exists for is a force-quit into airplane mode, where the session endpoint
 * cannot answer. It is the same read the tab bar makes.
 *
 * No cookie means no queue to open — signed out, or the cleared-cookie window
 * during sign-out — and the children render without a provider, exactly as
 * they did before it was lifted here: `useSyncEngine()` hands them a null
 * engine.
 */

const subscribeToNothing = () => () => {};
const noUser = () => null;

export function AppSyncProvider({ children }: { children: ReactNode }) {
  // The server render has no `document`, and these shells really are rendered
  // there — `/today` and `/workout` are prerendered and precached. A null
  // server snapshot is not a hydration mismatch: the store API allows the
  // client's first answer to differ.
  const userId = useSyncExternalStore(subscribeToNothing, readUserIdCookie, noUser);

  if (userId === null) return <>{children}</>;

  return <SyncEngineProvider userId={userId}>{children}</SyncEngineProvider>;
}
