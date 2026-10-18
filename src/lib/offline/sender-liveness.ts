/**
 * Whether the runtime that marked a queue row as sending is still alive.
 *
 * A row left at `sending` by a runtime that is gone — a force-quit app, a closed
 * tab — has to be taken back at once, or its group waits behind it. A row a live
 * runtime is sending right now has to be left alone, or both send it. The two
 * look the same in the table, so each runtime holds a Web Lock named for its
 * owner id for as long as its document lives: the browser releases it the
 * moment the document goes, however it went, which a stamp in the database
 * cannot do.
 *
 * Where the Web Locks API is missing nothing can be proven alive, so every other
 * runtime's row reads as left behind, which is how the queue behaved before
 * owners existed. The duplicate that can cost is harmless: the server answers a
 * second delivery from its idempotency ledger.
 */

const LOCK_PREFIX = "cyclefit-sender:";

export type SenderLiveness = {
  /** Resolves once this runtime's claim on `owner` is in place. */
  announce(owner: string): Promise<void>;
  /** The owner ids whose runtimes are alive right now. */
  liveOwners(): Promise<ReadonlySet<string>>;
};

type LockManagerLike = {
  request(name: string, callback: () => Promise<never>): Promise<unknown>;
  query(): Promise<{ held?: readonly { name?: string | undefined }[] | undefined }>;
};

function lockManager(): LockManagerLike | null {
  const nav = (globalThis as { navigator?: { locks?: LockManagerLike } }).navigator;
  return nav?.locks ?? null;
}

export const webLocksLiveness: SenderLiveness = {
  async announce(owner) {
    const locks = lockManager();
    if (locks === null) return;

    await new Promise<void>((granted) => {
      // The callback's promise never settles, which is what keeps the lock held
      // until the document is gone. A request the browser refuses leaves this
      // runtime unannounced, which reads as not alive: a duplicate, not a loss.
      locks
        .request(`${LOCK_PREFIX}${owner}`, () => {
          granted();
          return new Promise<never>(() => undefined);
        })
        .catch(() => granted());
    });
  },

  async liveOwners() {
    const locks = lockManager();
    if (locks === null) return new Set();

    try {
      const { held } = await locks.query();
      return new Set(
        (held ?? []).flatMap((lock) =>
          lock.name?.startsWith(LOCK_PREFIX)
            ? [lock.name.slice(LOCK_PREFIX.length)]
            : [],
        ),
      );
    } catch {
      return new Set();
    }
  },
};
