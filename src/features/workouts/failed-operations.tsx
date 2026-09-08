"use client";

import { useEffect, useRef, useState } from "react";

import { Button, Row, Section } from "@/components/controls";
import { useSyncEngine } from "@/features/offline/sync-engine-provider";
import { openSheet, toast, type SheetHandle } from "@/features/ui/sheet-store";
import { sessionQueueGroup } from "@/features/workouts/start-workout";
import type { OfflineDb, PendingOp } from "@/lib/offline/db";
import {
  discardOperation,
  listAllOps,
  retryFailedOperations,
} from "@/lib/offline/queue";
import type { SyncEngine } from "@/lib/offline/sync-engine";
import { isRecoverablePlannedStart, WorkoutRecovery } from "./workout-recovery";

/**
 * The way out of a halted queue (OFFLINE_SYNC.md §6, §11).
 *
 * §6 stops a group at its first permanently-failed operation, and a workout's
 * group is the whole session — so one operation the server will never accept,
 * a duplicate `add_set` answered with a 409 for instance, strands every set
 * logged after it. The queue has always known how to recover (`retryFailed
 * Operations` keeps the same `opId`, `discardOperation` hands the row back);
 * this is what puts both within reach of a thumb.
 *
 * A toast says that something failed, the moment it does; a row says what and
 * stays until it is dealt with; the sheet behind the row shows each failed
 * change with its payload before offering to throw it away — which §11
 * requires and PRODUCT_SPEC's "nothing silently lost" is the reason for. The
 * sheet closes after either action so what the row then says is derived from a
 * queue the engine has re-read, never from a list captured before the tap.
 */

function describe(op: PendingOp): string {
  return `${op.kind.replace(/_/g, " ")}${op.lastError ? ` — ${op.lastError}` : ""}`;
}

function countLabel(count: number): string {
  return count === 1
    ? "One change could not be saved"
    : `${count} changes could not be saved`;
}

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
  const { engine, db, queueOwnerId } = useSyncEngine();

  const group = sessionId === undefined ? null : sessionQueueGroup(sessionId);
  const failed = ops.filter(
    (op) => op.status === "failed" && (group === null || op.queueGroup === group),
  );

  /**
   * Said once per new failure, not on every render: the toast is for the
   * moment a set the user just tapped comes back refused, while the row below
   * is what stays.
   */
  const announced = useRef(0);
  useEffect(() => {
    if (failed.length > announced.current) toast(countLabel(failed.length));
    announced.current = failed.length;
  }, [failed.length]);

  if (failed.length === 0) return null;

  const first = failed[0];

  return (
    <Section testId="failed-operations-section">
      <Row
        icon="info"
        iconTint="var(--red)"
        danger
        title={countLabel(failed.length)}
        subtitle={
          first === undefined
            ? undefined
            : failed.length === 1
              ? describe(first)
              : `${describe(first)} · and ${failed.length - 1} more`
        }
        accessory="chevron"
        onClick={() =>
          openFailedOperations({ failed, group, engine, db, queueOwnerId })
        }
        testId="failed-operations"
      />
    </Section>
  );
}

/** Opens the recovery sheet directly, for surfaces that have no row of their own. */
export function openFailedOperations(input: {
  failed: PendingOp[];
  /** The queue group to retry, or null to retry every group. */
  group: string | null;
  engine: SyncEngine | null;
  db: OfflineDb | null;
  queueOwnerId: string | null;
}): SheetHandle {
  const handle: SheetHandle = openSheet((close) => (
    <FailedOperationsSheet
      {...input}
      close={close}
      lock={(busy) => handle.lock(busy)}
    />
  ));
  return handle;
}

function FailedOperationsSheet({
  failed: initial,
  group,
  engine,
  db,
  queueOwnerId,
  close,
  lock,
}: {
  failed: PendingOp[];
  group: string | null;
  engine: SyncEngine | null;
  db: OfflineDb | null;
  queueOwnerId: string | null;
  close: () => void;
  lock: (busy: boolean) => void;
}) {
  const [recovering, setRecovering] = useState(false);
  /**
   * Re-read from the queue on open rather than trusted from the tap. The
   * Today badge can be tapped before its own list of operations has loaded,
   * and a sheet that then showed nothing would be the recovery surface failing
   * at exactly the moment it was asked for.
   */
  const [failed, setFailed] = useState(initial);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (db === null) return;
    let cancelled = false;

    void listAllOps(db).then((all) => {
      if (cancelled) return;
      setFailed(
        all.filter(
          (op) => op.status === "failed" && (group === null || op.queueGroup === group),
        ),
      );
    });

    return () => {
      cancelled = true;
    };
  }, [db, group]);

  /**
   * A storage failure here is said on the sheet, which stays open.
   *
   * The caller is a click handler, so an escaping rejection would be an
   * unhandled one with nowhere to surface; and closing regardless would leave
   * the row behind saying the same thing it said before the tap, with nothing
   * to explain why. The list is refreshed either way so it stays true.
   */
  async function run(action: (store: OfflineDb) => Promise<unknown>): Promise<void> {
    setError(null);

    try {
      if (db === null) throw new Error("no offline store");
      await action(db);
    } catch {
      setError(
        "This device could not change the queue. Nothing was discarded or retried.",
      );
      await engine?.refreshState();
      return;
    }

    await engine?.refreshState();
    close();

    void engine?.triggerDrain();
  }

  return (
    <div data-testid="failed-operations-sheet">
      <h3>{countLabel(failed.length)}</h3>
      <div className="muted small" style={{ marginBottom: 12 }}>
        Later changes in the affected workout are waiting. Retry or review the failed
        change.
      </div>

      <ul className="faillist">
        {failed.map((op) => (
          <li key={op.opId}>
            <div className="small">
              <b>{op.kind.replace(/_/g, " ")}</b>
              {op.lastError ? <span className="dim"> — {op.lastError}</span> : null}
            </div>

            {/*
              Collapsed rather than hidden: the payload has to be readable
              before it can be thrown away, but it is not what the user is
              looking at the screen to read.
            */}
            <details>
              <summary className="small muted">Show what would be discarded</summary>
              <pre className="payload" data-testid={`failed-payload-${op.opId}`}>
                {JSON.stringify(op.payload, null, 2)}
              </pre>
            </details>

            {isRecoverablePlannedStart(op) ? (
              <WorkoutRecovery
                key={JSON.stringify([op.opId, op.payload])}
                op={op}
                db={db}
                engine={engine}
                queueOwnerId={queueOwnerId}
                disabled={recovering}
                onBusyChange={(busy) => {
                  lock(busy);
                  setRecovering(busy);
                }}
                onRecovered={() => {
                  toast("Recovery accepted. Remaining changes are syncing.");
                  close();
                }}
              />
            ) : null}

            <Button
              disabled={recovering}
              size="sm"
              variant="danger"
              icon="trash"
              data-testid={`discard-${op.opId}`}
              onClick={() => void run((store) => discardOperation(store, op.opId))}
            >
              Discard this change
            </Button>
          </li>
        ))}
      </ul>

      {error ? (
        <p className="small err" role="alert" data-testid="failed-operations-error">
          {error}
        </p>
      ) : null}

      <div className="actions">
        <Button
          variant="primary"
          icon="reset"
          data-testid="retry-failed"
          disabled={recovering}
          onClick={() =>
            void run((store) => retryFailedOperations(store, group ?? undefined))
          }
        >
          Try again
        </Button>
      </div>
    </div>
  );
}
