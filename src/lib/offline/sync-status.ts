import type { PendingOp } from "./db";

/**
 * The sync state machine (docs/OFFLINE_SYNC.md §8).
 *
 * A pure derivation over queue rows, deliberately separate from the engine that
 * produces them. The logger header, the per-set indicator and the Today badge
 * all read the same function over different slices of the queue, so there is one
 * definition of what "Saved" means rather than one per screen.
 *
 * That single definition is a product requirement, not tidiness: PRODUCT_SPEC
 * §14 forbids claiming "Saved" for data that only exists on the phone, and a
 * screen computing its own badge is how that promise gets broken quietly.
 */

export type SyncStatus = "saved" | "saving" | "offline" | "pending" | "failed";

/** The wording §8 fixes. Screens read these rather than inventing their own. */
export const SYNC_STATUS_LABELS: Record<SyncStatus, string> = {
  saved: "Saved",
  saving: "Saving",
  offline: "Offline",
  pending: "Pending sync",
  failed: "Sync failed",
};

/**
 * Which state a set of queued operations is in.
 *
 * Precedence, highest first, and each step is load-bearing:
 *
 * - `failed` outranks everything, because it is the only state that needs a
 *   person. A group holding a parked operation is not making progress no matter
 *   what else in it is in flight.
 * - `saving` next: something is actually on the wire.
 * - `offline` before `pending`, because "waiting for the next attempt" reads as
 *   momentary and "no connection" does not, and telling a user in a gym
 *   basement that their sets are merely pending is the wrong story.
 * - `saved` only when the queue is empty. Nothing else may claim it.
 *
 * `reachable` folds both signals §8 names — `navigator.onLine` and whether the
 * last attempt failed at the network layer — into one input. The doc treats them
 * as one condition and the research is explicit that neither is trustworthy
 * alone on iOS Safari, so the engine decides what reachable means and this
 * function does not guess.
 */
export function deriveSyncStatus(input: {
  ops: readonly PendingOp[];
  reachable: boolean;
}): SyncStatus {
  const { ops, reachable } = input;

  if (ops.length === 0) return "saved";
  if (ops.some((op) => op.status === "failed")) return "failed";
  if (ops.some((op) => op.status === "sending")) return "saving";
  if (!reachable) return "offline";

  return "pending";
}
