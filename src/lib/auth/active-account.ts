import type { AccountCoordinator } from "./account-state";

/**
 * The account this document is acting for, for code that runs outside React:
 * request helpers, polling loops, and continuations that resume after an
 * await.
 *
 * The account provider binds its coordinator here. Account-bound work
 * captures a snapshot when it starts, sends the snapshot's owner as the
 * expected owner, and checks the snapshot again before anything it does next.
 * A snapshot from before an account change is never current again, because
 * epochs only increase, so a continuation that checks can neither start a
 * follow-up request nor update shared UI for the account that replaced it.
 */

export type AccountSnapshot = Readonly<{ ownerId: string; epoch: number }>;

/** Work started for an account the document no longer shows. */
export class StaleAccountError extends Error {
  constructor() {
    super("The signed-in account changed, so this was abandoned.");
    this.name = "StaleAccountError";
  }
}

let bound: AccountCoordinator | null = null;

/** Called by the account provider; the returned function unbinds it. */
export function bindActiveAccount(coordinator: AccountCoordinator): () => void {
  bound = coordinator;
  return () => {
    if (bound === coordinator) bound = null;
  };
}

/**
 * The owner private work may start for now: null when nobody is signed in,
 * nothing is bound, or a transition is blocking private views and writes.
 */
export function activeAccount(): AccountSnapshot | null {
  if (bound === null || bound.isBlocked()) return null;
  const { ownerId, epoch } = bound.getState();
  return ownerId === null ? null : { ownerId, epoch };
}

/**
 * True while a transition blocks private views and writes. `activeAccount()`
 * is null then too, but so it is when nobody is signed in; account-bound work
 * starting now must be refused, not sent without an expected owner.
 */
export function accountTransitionPending(): boolean {
  return bound?.isBlocked() ?? false;
}

/** Whether work started under `snapshot` may still show or write anything. */
export function isAccountCurrent(snapshot: AccountSnapshot): boolean {
  return bound?.isCurrent(snapshot.ownerId, snapshot.epoch) ?? false;
}

/** Throws `StaleAccountError` when `snapshot` is no longer current; null passes. */
export function assertAccountCurrent(snapshot: AccountSnapshot | null): void {
  if (snapshot !== null && !isAccountCurrent(snapshot)) throw new StaleAccountError();
}

/**
 * A request came back 403 with the account-mismatch reason: the server's
 * session is not the owner this document believes it is. Ask again.
 */
export function reportAccountMismatch(): void {
  void bound?.recheck();
}
