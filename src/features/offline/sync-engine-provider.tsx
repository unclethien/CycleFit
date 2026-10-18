"use client";

import {
  createContext,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";

import { forgetOfflineDb, getOfflineDb, type OfflineDb } from "@/lib/offline/db";
import { ReauthenticationPrompt } from "@/features/offline/reauthentication-prompt";
import {
  createSyncEngine,
  type SyncEngine,
  type SyncEngineState,
} from "@/lib/offline/sync-engine";

/**
 * Mounts the offline sync engine for the signed-in user.
 *
 * The engine is the only thing that talks to `/api/workouts/ops`; every screen
 * writes to the Dexie queue and lets the drain deliver it (OFFLINE_SYNC.md §4).
 *
 * One instance per document, held at module scope rather than in state. Two
 * engines in one tab would each reclaim stranded `sending` rows table-wide at
 * drain start and then race over the same queue — the very double-send the
 * cross-runtime case documents as unavoidable, reintroduced where it is not.
 *
 * The engine is keyed on the user, because the queue is. IndexedDB is scoped to
 * the origin and the server takes the user from the session cookie, so a shared
 * store would let one person's queued work be delivered under the next person's
 * session on the same browser.
 *
 * `useSyncExternalStore`, not an effect writing to `useState`: the engine
 * already exposes `subscribe`/`getState`, which is exactly this hook's contract,
 * and driving it through state instead means a cascading render on every mount.
 */

const INITIAL_STATE: SyncEngineState = {
  initialized: false,
  status: "saved",
  pendingCount: 0,
  reauthRequired: false,
  reachable: true,
  snapshotStale: false,
};

let engine: SyncEngine | null = null;
let engineUserId: string | null = null;
let engineUnavailable = false;

/**
 * The singleton for one user, created on first use.
 *
 * Lazily rather than at module scope because `getOfflineDb` opens IndexedDB,
 * which does not exist during the server render of a client component — and
 * Serwist precaches these shells, so that render really happens.
 */
export function getSyncEngine(userId: string): SyncEngine | null {
  if (engine !== null && engineUserId === userId) return engine;
  if (engineUnavailable) return null;

  // A different user signed in on this browser. Stop the previous drain before
  // opening the next queue, so two engines never run side by side.
  if (engine !== null) resetSyncEngine();

  try {
    engine = createSyncEngine({ db: getOfflineDb(userId), queueOwnerId: userId });
    engineUserId = userId;
  } catch {
    // No IndexedDB — a locked-down browser, or a private window on an older
    // WebKit. The app stays usable online; it simply cannot queue.
    engineUnavailable = true;
  }

  return engine;
}

/** The queue this user's writes go to. */
export function getSyncDb(userId: string): OfflineDb {
  return getOfflineDb(userId);
}

/**
 * Stops the engine and forgets the queue it was draining.
 *
 * Sign-out calls this. Stopping is what matters: it removes the drain triggers
 * so nothing keeps delivering the departing user's operations. Their queued
 * work is left on the device rather than deleted — it is theirs, it is not
 * reachable from anyone else's session now that the database is named after
 * them, and it drains when they sign back in.
 */
export function resetSyncEngine(): void {
  engine?.stop();
  engine = null;
  engineUserId = null;
  engineUnavailable = false;
  forgetOfflineDb();
}

const UserContext = createContext<string | null>(null);

function subscribeFor(userId: string | null) {
  return (onStoreChange: () => void): (() => void) => {
    if (userId === null) return () => {};

    const current = getSyncEngine(userId);
    if (current === null) return () => {};

    return current.subscribe(onStoreChange);
  };
}

function snapshotFor(userId: string | null) {
  return (): SyncEngineState =>
    userId === null
      ? INITIAL_STATE
      : (getSyncEngine(userId)?.getState() ?? INITIAL_STATE);
}

/** The server render has no queue, so it reports the empty one. */
function getServerSnapshot(): SyncEngineState {
  return INITIAL_STATE;
}

export function useSyncEngine(): {
  engine: SyncEngine | null;
  db: OfflineDb | null;
  state: SyncEngineState;
  queueOwnerId: string | null;
} {
  const userId = useContext(UserContext);

  const state = useSyncExternalStore(
    subscribeFor(userId),
    snapshotFor(userId),
    getServerSnapshot,
  );

  if (typeof window === "undefined" || userId === null) {
    return { engine: null, db: null, state, queueOwnerId: userId };
  }

  // Safe during render: both are module singletons and reading them never
  // schedules an update — the subscription above is what drives re-renders.
  return {
    engine: getSyncEngine(userId),
    db: getSyncDb(userId),
    state,
    queueOwnerId: userId,
  };
}

/**
 * Registers the drain triggers for as long as the app is mounted.
 *
 * Rendered around whatever needs the queue rather than in the root layout, so
 * the signed-out pages never open IndexedDB at all.
 */
export function SyncEngineProvider({
  userId,
  children,
}: {
  userId: string;
  children: React.ReactNode;
}) {
  const [blockedUserId, setBlockedUserId] = useState<string | null>(null);
  const identityMismatch = blockedUserId === userId;

  useEffect(() => {
    const current = getSyncEngine(userId);

    if (identityMismatch) {
      current?.stop();
      return;
    }

    return current?.start();
  }, [identityMismatch, userId]);

  return (
    <UserContext.Provider value={userId}>
      <SyncReauthentication
        queueOwnerId={userId}
        onIdentityMismatch={() => setBlockedUserId(userId)}
        onIdentityConfirmed={() => setBlockedUserId(null)}
      />
      {children}
    </UserContext.Provider>
  );
}

function SyncReauthentication({
  queueOwnerId,
  onIdentityMismatch,
  onIdentityConfirmed,
}: {
  queueOwnerId: string;
  onIdentityMismatch: () => void;
  onIdentityConfirmed: () => void;
}) {
  const { engine: current, state } = useSyncEngine();

  if (current === null) return null;

  return (
    <ReauthenticationPrompt
      queueOwnerId={queueOwnerId}
      engine={current}
      required={state.reauthRequired}
      pendingCount={state.pendingCount}
      onIdentityMismatch={onIdentityMismatch}
      onIdentityConfirmed={onIdentityConfirmed}
    />
  );
}
