"use client";

import { useEffect, useSyncExternalStore } from "react";

import { getOfflineDb } from "@/lib/offline/db";
import {
  createSyncEngine,
  type SyncEngine,
  type SyncEngineState,
} from "@/lib/offline/sync-engine";

/**
 * Mounts the offline sync engine for the signed-in app.
 *
 * The engine is the only thing that talks to `/api/workouts/ops`; every screen
 * writes to the Dexie queue and lets the drain deliver it (OFFLINE_SYNC.md §4).
 *
 * One instance per document, held at module scope rather than in state. Two
 * engines in one tab would each reclaim stranded `sending` rows table-wide at
 * drain start and then race over the same queue — the very double-send the
 * cross-runtime case documents as unavoidable, reintroduced where it is not.
 *
 * `useSyncExternalStore`, not an effect writing to `useState`: the engine
 * already exposes `subscribe`/`getState`, which is exactly this hook's contract,
 * and driving it through state instead means a cascading render on every mount.
 */

const INITIAL_STATE: SyncEngineState = {
  status: "saved",
  pendingCount: 0,
  reauthRequired: false,
  reachable: true,
};

let engine: SyncEngine | null = null;
let engineUnavailable = false;

/**
 * The singleton, created on first use.
 *
 * Lazily rather than at module scope because `getOfflineDb` opens IndexedDB,
 * which does not exist during the server render of a client component — and
 * Serwist precaches these shells, so that render really happens.
 */
export function getSyncEngine(): SyncEngine | null {
  if (engine !== null || engineUnavailable) return engine;

  try {
    engine = createSyncEngine({ db: getOfflineDb() });
  } catch {
    // No IndexedDB — a locked-down browser, or a private window on an older
    // WebKit. The app stays usable online; it simply cannot queue.
    engineUnavailable = true;
  }

  return engine;
}

/** Test seam: drops the singleton between cases. */
export function resetSyncEngine(): void {
  engine?.stop();
  engine = null;
  engineUnavailable = false;
}

function subscribe(onStoreChange: () => void): () => void {
  const current = getSyncEngine();
  if (current === null) return () => {};

  return current.subscribe(onStoreChange);
}

function getSnapshot(): SyncEngineState {
  return getSyncEngine()?.getState() ?? INITIAL_STATE;
}

/** The server render has no queue, so it reports the empty one. */
function getServerSnapshot(): SyncEngineState {
  return INITIAL_STATE;
}

export function useSyncEngineState(): SyncEngineState {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}

export function useSyncEngine(): {
  engine: SyncEngine | null;
  state: SyncEngineState;
} {
  const state = useSyncEngineState();

  // Safe during render: the engine is a module singleton, and reading it never
  // schedules an update — the subscription above is what drives re-renders.
  return { engine: typeof window === "undefined" ? null : getSyncEngine(), state };
}

/**
 * Registers the drain triggers for as long as the app is mounted.
 *
 * Rendered around whatever needs the queue rather than in the root layout, so
 * the signed-out pages never open IndexedDB at all.
 */
export function SyncEngineProvider({ children }: { children: React.ReactNode }) {
  useEffect(() => getSyncEngine()?.start(), []);

  return <>{children}</>;
}
