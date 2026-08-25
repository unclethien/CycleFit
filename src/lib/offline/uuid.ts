import { uuidv7 } from "uuidv7";

/**
 * Mints the identity of one queued operation (docs/OFFLINE_SYNC.md §3).
 *
 * UUIDv7 rather than `crypto.randomUUID()`, which is v4 only — the time-sortable
 * prefix is what makes the id useful as an audit trail against
 * `client_operations.operation_id`, whose column DATA_MODEL.md specifies as
 * client-generated v7.
 *
 * A named function rather than importing the package at every call site: this is
 * the one seam a test can stub to make ids order deterministically, and there is
 * exactly one place to change if the generator ever moves.
 *
 * Note what this id is NOT for. Ordering the drain is `pendingOps.seq`'s job
 * (§2) — a phone whose clock is corrected mid-session would mint v7 ids that
 * sort backwards, and the queue has to survive that.
 */
export function newOperationId(): string {
  return uuidv7();
}
