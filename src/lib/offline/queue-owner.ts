/**
 * Binds a queue delivery to the user whose IndexedDB contains it.
 *
 * Session cookies are shared across tabs, while each queue is not. Carrying the
 * immutable database owner on every request lets the server reject a delivery
 * if another tab changes the shared session between client-side verification
 * and the eventual POST.
 */
export const QUEUE_OWNER_HEADER = "x-cyclefit-queue-owner";
