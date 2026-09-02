"use client";

import { useState } from "react";

import { useSyncEngine } from "@/features/offline/sync-engine-provider";
import { discardOperation, retryFailedOperations } from "@/lib/offline/queue";
import { sessionQueueGroup } from "@/features/workouts/start-workout";
import type { PendingOp } from "@/lib/offline/db";

/**
 * The way out of a halted queue (OFFLINE_SYNC.md §6, §11).
 *
 * §6 stops a group at its first permanently-failed operation, and a workout's
 * group is the whole session — so one operation the server will never accept,
 * a duplicate `add_set` answered with a 409 for instance, strands every set
 * logged after it. The queue has always known how to recover (`retryFailed
 * Operations` keeps the same `opId`, `discardOperation` hands the row back);
 * until now nothing on any screen called either, which made the escape hatch
 * real in the code and unreachable in the app.
 *
 * Discard shows the payload before it throws it away, which §11 requires and
 * PRODUCT_SPEC's "nothing silently lost" is the reason for: the user has to be
 * able to see and copy the set they are about to give up on.
 */

export function FailedOperations({
  sessionId,
  ops,
}: {
  /**
   * The workout to show failures for, or absent for every group there is.
   *
   * Absent is not a convenience. A queued end operation the server refuses
   * resolves the session to null — correctly, since the queue is newer than the
   * snapshot — and the screen then has no session to scope a surface to, while
   * the operation that caused it sits parked and halting the group. Scoped to a
   * session only, the way out would vanish at exactly the moment it was needed.
   * The same absence covers a parked check-in, which belongs to no workout and
   * has no other screen to be recovered from.
   */
  sessionId?: string;
  ops: PendingOp[];
}) {
  const { engine, db } = useSyncEngine();
  const [busy, setBusy] = useState(false);

  const group = sessionId === undefined ? null : sessionQueueGroup(sessionId);
  const failed = ops.filter(
    (op) => op.status === "failed" && (group === null || op.queueGroup === group),
  );

  if (failed.length === 0) return null;

  /**
   * A storage failure here is swallowed rather than rethrown.
   *
   * The caller is a click handler, so an escaping rejection would be an
   * unhandled one with nowhere to surface — and the honest report is on screen
   * already: the operation is still listed as failed, because nothing removed
   * it. Refreshing regardless is what keeps that list true.
   */
  async function run(action: () => Promise<unknown>): Promise<void> {
    setBusy(true);

    try {
      await action();
    } catch {
      // Left in the queue, still shown above.
    }

    await engine?.refreshState();
    setBusy(false);

    void engine?.triggerDrain();
  }

  return (
    <section
      className="flex flex-col gap-3 rounded-xl border border-[var(--color-danger)] px-4 py-3"
      data-testid="failed-operations"
    >
      <div>
        <h2 className="font-medium">
          {failed.length === 1
            ? "One change could not be saved"
            : `${failed.length} changes could not be saved`}
        </h2>
        <p className="mt-1 text-sm text-[var(--color-ink-muted)]">
          Later changes in the affected workout are waiting. Retry or review the failed
          change.
        </p>
      </div>

      <ul className="flex flex-col gap-3">
        {failed.map((op) => (
          <li key={op.opId} className="flex flex-col gap-2 text-sm">
            <span>
              <span className="font-medium">{op.kind.replace(/_/g, " ")}</span>
              {op.lastError ? ` — ${op.lastError}` : null}
            </span>

            {/*
              Collapsed rather than hidden: the payload has to be readable
              before it can be thrown away, but it is not what the user is
              looking at the screen to read.
            */}
            <details>
              <summary className="cursor-pointer text-[var(--color-ink-muted)]">
                Show what would be discarded
              </summary>
              <pre
                className="mt-1 overflow-x-auto rounded-lg bg-[var(--color-surface-raised)] p-2 text-xs"
                data-testid={`failed-payload-${op.opId}`}
              >
                {JSON.stringify(op.payload, null, 2)}
              </pre>
            </details>

            <button
              type="button"
              data-testid={`discard-${op.opId}`}
              disabled={busy}
              className="min-h-11 self-start rounded-lg border border-[var(--color-border-subtle)] px-3"
              onClick={() =>
                void run(() => (db ? discardOperation(db, op.opId) : Promise.resolve()))
              }
            >
              Discard this change
            </button>
          </li>
        ))}
      </ul>

      <button
        type="button"
        data-testid="retry-failed"
        disabled={busy}
        className="min-h-11 rounded-lg bg-[var(--color-accent)] px-4 font-medium text-[var(--color-accent-ink)]"
        onClick={() =>
          void run(() =>
            db ? retryFailedOperations(db, group ?? undefined) : Promise.resolve(),
          )
        }
      >
        Try again
      </button>
    </section>
  );
}
