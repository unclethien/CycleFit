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
  failedCount: 0,
  reauthRequired: false,
  reachable: true,
  snapshotStale: false,
  drainRefreshes: 0,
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

/**
 * One subscribe function per user, so `useSyncExternalStore` keeps its
 * subscription across renders. A function that is new every render is torn down
 * and re-attached on each one, and the re-attach re-reads the store.
 */
const subscribers = new Map<string, (onStoreChange: () => void) => () => void>();
const snapshotReaders = new Map<string, () => SyncEngineState>();

function noSubscription(): () => void {
  return () => {};
}

function readInitialState(): SyncEngineState {
  return INITIAL_STATE;
}

function subscribeFor(userId: string | null) {
  if (userId === null) return noSubscription;

  let subscribe = subscribers.get(userId);
  if (subscribe === undefined) {
    subscribe = (onStoreChange) => {
      const current = getSyncEngine(userId);
      return current === null ? () => {} : current.subscribe(onStoreChange);
    };
    subscribers.set(userId, subscribe);
  }
  return subscribe;
}

function snapshotFor(userId: string | null) {
  if (userId === null) return readInitialState;

  let read = snapshotReaders.get(userId);
  if (read === undefined) {
    read = () => getSyncEngine(userId)?.getState() ?? INITIAL_STATE;
    snapshotReaders.set(userId, read);
  }
  return read;
}

/** The server render has no queue, so it reports the empty one. */
function getServerSnapshot(): SyncEngineState {
  return INITIAL_STATE;
}

type SyncHandles = {
  engine: SyncEngine | null;
  db: OfflineDb | null;
  queueOwnerId: string | null;
};

const NO_HANDLES: SyncHandles = { engine: null, db: null, queueOwnerId: null };
const handlesByUser = new Map<string, SyncHandles>();

/**
 * Safe during render: the engine and queue are module singletons and reading
 * them never schedules an update. The object is reused for as long as both are
 * the same, so a component can depend on it without re-running.
 */
function handlesFor(userId: string | null): SyncHandles {
  if (userId === null) return NO_HANDLES;
  if (typeof window === "undefined") {
    return { engine: null, db: null, queueOwnerId: userId };
  }

  const engineNow = getSyncEngine(userId);
  const dbNow = getSyncDb(userId);
  const cached = handlesByUser.get(userId);
  if (cached !== undefined && cached.engine === engineNow && cached.db === dbNow) {
    return cached;
  }

  const handles: SyncHandles = { engine: engineNow, db: dbNow, queueOwnerId: userId };
  handlesByUser.set(userId, handles);
  return handles;
}

/**
 * The engine, the queue and the owner, without subscribing to the engine's
 * published state.
 *
 * For code that writes to the queue or reads it on demand and never renders
 * from the sync label. The engine republishes on every queue change, and a
 * component that only hands an operation to it has no reason to render each
 * time.
 */
export function useSyncHandles(): SyncHandles {
  return handlesFor(useContext(UserContext));
}

export function useSyncEngine(): SyncHandles & { state: SyncEngineState } {
  const userId = useContext(UserContext);

  const state = useSyncExternalStore(
    subscribeFor(userId),
    snapshotFor(userId),
    getServerSnapshot,
  );

  return { ...handlesFor(userId), state };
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
