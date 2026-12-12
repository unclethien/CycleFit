import Dexie from "dexie";

import { getOfflineDb, offlineDatabaseName } from "@/lib/offline/db";

/**
 * What CycleFit keeps on a device for one signed-in user, and how to remove it.
 *
 * Signing out deliberately leaves it: the queue holds the person's own
 * unsynced work and drains when they sign back in. On a phone that is being
 * lent, sold or lost it is also a copy of their training history, so sign-out
 * can offer to take it away. Client-only.
 */

/**
 * Operations queued on this device that the server has not acknowledged.
 *
 * Rejects when the store cannot be read. An unreadable count is not zero: the
 * caller is deciding what to warn about before data is erased, and "nothing to
 * lose" must only be said when the queue was actually counted.
 */
export async function countUnsyncedOperations(userId: string): Promise<number> {
  return getOfflineDb(userId).pendingOps.count();
}

/** Storage keys that belong to one user, by the id they carry. */
function userStorageKeys(userId: string): string[] {
  if (typeof localStorage === "undefined") return [];

  const keys: string[] = [];
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index);
    if (key !== null && key.startsWith("cyclefit") && key.includes(userId)) {
      keys.push(key);
    }
  }
  return keys;
}

/**
 * Removes this user's offline database and the local copies kept beside it.
 *
 * Throws when the database cannot be deleted, so the caller can say the device
 * was not cleared rather than claim it was. The rest is best effort: a refused
 * storage call must not stop the sign-out the person asked for.
 */
export async function removeDeviceData(userId: string): Promise<void> {
  for (const key of userStorageKeys(userId)) {
    try {
      localStorage.removeItem(key);
    } catch {
      // Storage may be unavailable (private mode); the database is the part
      // that matters and is reported separately.
    }
  }

  if (typeof caches !== "undefined") {
    // Exercise media the worker cached, which includes the person's own.
    await caches.delete("cyclefit-media").catch(() => false);
  }

  await Dexie.delete(offlineDatabaseName(userId));
}
