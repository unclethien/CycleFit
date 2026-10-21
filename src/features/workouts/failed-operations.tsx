"use client";

import { useEffect, useRef, useState } from "react";

import { Button, Row, Section } from "@/components/nx";
import { useSyncHandles } from "@/features/offline/sync-engine-provider";
import { openConfirm } from "@/features/ui/confirm-sheet";
import { openSheet, toast, type SheetHandle } from "@/features/ui/sheet-store";
import {
  buildLookup,
  EMPTY_LOOKUP,
  isRatingOnly,
  summarizeOperation,
  type OperationLookup,
} from "@/features/workouts/failed-operation-summary";
import { sessionQueueGroup } from "@/features/workouts/start-workout";
import { activeAccount } from "@/lib/auth/active-account";
import { readSnapshot, type OfflineDb, type PendingOp } from "@/lib/offline/db";
import {
  discardOperation,
  discardQueueGroup,
  isStartBlockedByOpenSession,
  isUnconfirmedRepeat,
  keepAsSecondWorkout,
  listAllOps,
  listGroupOps,
  retryFailedOperations,
} from "@/lib/offline/queue";
import type { SyncEngine } from "@/lib/offline/sync-engine";
import { accountStillCurrent } from "@/lib/query/account-fetch";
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
 * change, as a line of the log and with its payload one fold deeper, before
 * offering to throw it away — which §11 requires and PRODUCT_SPEC's "nothing
 * silently lost" is the reason for.
 * Throwing it away takes a second, deliberate tap that names what is lost,
 * because the server never received the operation and nothing else holds it. The
 * sheet closes after either action so what the row then says is derived from a
 * queue the engine has re-read, never from a list captured before the tap.
 */

/** What each queued change is, in the words a person would use for it. */
const OPERATION_LABELS: Record<PendingOp["kind"], string> = {
  start_session: "Starting a workout",
  complete_set: "A set you logged",
  edit_set: "A change to a logged set",
  add_set: "A set you added",
  remove_set: "A set you removed",
  substitute_exercise: "An exercise you swapped",
  finish_session: "Finishing a workout",
  abandon_session: "Ending a workout early",
  checkin: "A check-in",
  flag_pain: "A pain flag",
};

const REFUSED = "The server did not accept this change.";

function operationLabel(op: PendingOp): string {
  if (op.kind === "edit_set" && isRatingOnly(op.payload)) return "How a set felt";
  return OPERATION_LABELS[op.kind];
}

/**
 * Why the change is parked, said as what it means for the person.
 *
 * The server's own sentence is kept when it has one, since the refusals are
 * written to be read; a bare status line ("Request failed (400)") is not, and
 * reads as the plain refusal it is. The raw text stays in the sheet's details.
 */
function operationMessage(op: PendingOp): string {
  if (isStartBlockedByOpenSession(op)) return "Another workout is already open";
  if (isUnconfirmedRepeat(op)) return "This day was already finished";
  const error = op.lastError?.trim() ?? "";
  if (error === "" || /^Request failed \(\d+\)$/.test(error)) return REFUSED;
  return error;
}

function describe(op: PendingOp): string {
  if (isStartBlockedByOpenSession(op)) return operationMessage(op);
  return `${operationLabel(op)} — ${operationMessage(op)}`;
}

/**
 * Everything queued behind a workout's start, which discarding the workout takes
 * with it: ticked sets, typed corrections, added sets and a queued finish alike.
 * Counted by operation, not by the sets that read as done now, since a set
 * unticked since is still a change this phone holds the only copy of.
 */
function changesBehindStart(ops: readonly PendingOp[]): PendingOp[] {
  return ops.filter((op) => op.kind !== "start_session");
}

/**
 * What discarding this operation actually destroys.
 *
 * Named by kind rather than left generic, because "discard this change" reads
 * like undoing an edit when for a logged set it is the loss of work nobody else
 * has a copy of.
 */
function discardWarning(op: PendingOp): string {
  const subject =
    op.kind === "edit_set" && isRatingOnly(op.payload)
      ? "how the set felt"
      : op.kind === "complete_set" || op.kind === "add_set" || op.kind === "edit_set"
        ? "the set logged here"
        : op.kind === "start_session"
          ? "this workout and its place in the plan"
          : op.kind === "finish_session"
            ? "the end of this workout"
            : op.kind === "checkin" || op.kind === "flag_pain"
              ? "what you recorded"
              : "this change";
  return `Discarding removes ${subject} for good. The server never received it, so this device holds the only copy and no other device can bring it back.`;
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
  const { engine, db, queueOwnerId } = useSyncHandles();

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
        iconTint="var(--nx-danger)"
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
  /** Everything queued for each workout whose start was refused, by queue group. */
  const [held, setHeld] = useState<Record<string, PendingOp[]>>({});
  /** The names and set numbers the changes refer to, once they have been read. */
  const [lookup, setLookup] = useState<OperationLookup>(EMPTY_LOOKUP);
  const [error, setError] = useState<string | null>(null);
  /**
   * The operation whose discard is awaiting confirmation, if any.
   *
   * Discarding is the one action here that cannot be undone and that no other
   * device can repair: the server never received this operation, so this queue
   * holds the only copy of what it carries. `Try again` and recovery are both
   * safe to mistap; this is not, so it asks first — the same bargain the draft
   * cycle deletion makes for something that loses far less.
   */
  const [confirming, setConfirming] = useState<string | null>(null);

  useEffect(() => {
    if (db === null) return;
    let cancelled = false;

    // The snapshot only names things: without it the changes still read, with
    // their numbers and no exercise.
    void Promise.all([listAllOps(db), readSnapshot(db).catch(() => null)]).then(
      ([all, snapshot]) => {
        if (cancelled) return;
        setLookup(buildLookup(snapshot, all));
        setFailed(
          all.filter(
            (op) =>
              op.status === "failed" && (group === null || op.queueGroup === group),
          ),
        );
        const byGroup: Record<string, PendingOp[]> = {};
        for (const op of all) (byGroup[op.queueGroup] ??= []).push(op);
        setHeld(byGroup);
      },
    );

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
    // The queue is its owner's whoever is signed in, so the write itself always
    // lands; what follows it is this sheet speaking, and only to that account.
    const account = activeAccount();
    setError(null);

    try {
      if (db === null) throw new Error("no offline store");
      await action(db);
    } catch {
      if (!accountStillCurrent(account)) return;
      setError(
        "This device could not change the queue. Nothing was discarded or retried.",
      );
      await engine?.refreshState();
      return;
    }

    await engine?.refreshState();
    if (!accountStillCurrent(account)) return;
    close();

    void engine?.triggerDrain();
  }

  /**
   * A start refused because a workout is already open. Both ways out end this
   * phone's copy of the workout, together with every change queued behind its
   * start, because none of them can land on a session the server never made;
   * they differ in what the person is taken to. The changes are shown first and
   * the discard names how many there are, since this device holds the only copy.
   * The way that keeps the workout is not a button here: finishing or
   * abandoning the other workout, then "Try again", lands this one whole.
   */
  async function resolveOpenElsewhere(
    op: PendingOp,
    openTheOther: boolean,
  ): Promise<void> {
    // Read at the tap, not trusted from the list loaded on open: a discard that
    // missed the changes behind this start would skip the question about them.
    let queued: PendingOp[];
    try {
      if (db === null) throw new Error("no offline store");
      queued = await listGroupOps(db, op.queueGroup);
    } catch {
      setError("This device could not read the queue. Nothing was discarded.");
      return;
    }
    const behind = changesBehindStart(queued);
    const go = (): void =>
      void run(async (store) => {
        await discardQueueGroup(store, op.queueGroup);
        const snapshot = openTheOther
          ? await engine?.refreshSnapshot().catch(() => null)
          : null;
        toast(
          openTheOther && snapshot?.activeSession
            ? "Opened the other workout."
            : openTheOther
              ? "Discarded. Your open workout shows once this phone is online."
              : "Discarded this workout.",
        );
      });

    if (behind.length === 0) {
      go();
      return;
    }

    const finishQueued = behind.some((op) => op.kind === "finish_session");
    openConfirm({
      title: "Discard this workout?",
      body: `${behind.length === 1 ? "One change" : `${String(behind.length)} changes`} made on this phone for it will be discarded${finishQueued ? ", including its finish" : ""}. The server never received them, so no other device can bring them back.`,
      confirmLabel: "Discard it",
      cancelLabel: "Keep it for now",
      danger: true,
      testId: `open-elsewhere-confirm-${op.opId}`,
      onConfirm: go,
    });
  }

  return (
    <div className="grid gap-4" data-testid="failed-operations-sheet">
      <div>
        <h3>{countLabel(failed.length)}</h3>
        <p className="text-[length:var(--nx-fs-secondary)] leading-snug text-nx-muted">
          Later changes in the affected workout are waiting. Retry or review the failed
          change.
        </p>
      </div>

      <ul className="nx-box">
        {failed.map((op) => (
          <li key={op.opId} className="nx-failed">
            <p className="text-[length:var(--nx-fs-secondary)] leading-snug">
              <b className="font-semibold">{operationLabel(op)}</b>
              <span className="text-nx-muted"> — {operationMessage(op)}</span>
            </p>

            {/*
              Collapsed rather than hidden: what would be lost has to be
              readable before it can be thrown away, but it is not what the
              user is looking at the screen to read. It is said as the line of
              the logbook it is; the operation's name, the server's words and
              the payload are one more fold down, for whoever needs them.
            */}
            <details>
              <summary className="nx-failed-summary">
                Show what would be discarded
              </summary>
              <p
                className="py-1.5 text-[length:var(--nx-fs-secondary)] leading-snug"
                data-testid={`failed-summary-${op.opId}`}
              >
                {summarizeOperation(op, lookup)}
              </p>
              <details>
                <summary className="nx-failed-summary">Technical details</summary>
                <p
                  className="py-1.5 text-[length:var(--nx-fs-caption)] break-words text-nx-muted"
                  data-testid={`failed-reason-${op.opId}`}
                >
                  {op.kind.replace(/_/g, " ")}
                  {op.lastError ? ` — ${op.lastError}` : ""}
                </p>
                <pre
                  className="nx-failed-payload"
                  data-testid={`failed-payload-${op.opId}`}
                >
                  {JSON.stringify(op.payload, null, 2)}
                </pre>
              </details>
            </details>

            {isStartBlockedByOpenSession(op) ? (
              <div className="grid gap-2" data-testid={`open-elsewhere-${op.opId}`}>
                <p className="text-[length:var(--nx-fs-secondary)] leading-snug text-nx-muted">
                  Another workout is already open for you, on another device or one this
                  phone has not finished with, so this one could not start. The sets
                  logged here are waiting behind this start and cannot be saved while it
                  is refused. Finish or abandon the other workout, then Try again to
                  keep this one. Or discard this one for good.
                </p>
                <details>
                  <summary className="nx-failed-summary">
                    Show everything this phone would discard
                  </summary>
                  <ul
                    className="grid gap-1 py-1.5 text-[length:var(--nx-fs-secondary)] leading-snug"
                    data-testid={`open-elsewhere-summary-${op.opId}`}
                  >
                    {(held[op.queueGroup] ?? [op]).map((queued) => (
                      <li key={queued.opId}>{summarizeOperation(queued, lookup)}</li>
                    ))}
                  </ul>
                  <details>
                    <summary className="nx-failed-summary">Technical details</summary>
                    <pre
                      className="nx-failed-payload"
                      data-testid={`open-elsewhere-payload-${op.opId}`}
                    >
                      {JSON.stringify(
                        (held[op.queueGroup] ?? [op]).map(({ kind, payload }) => ({
                          kind,
                          payload,
                        })),
                        null,
                        2,
                      )}
                    </pre>
                  </details>
                </details>
                <Button
                  size="sm"
                  variant="primary"
                  disabled={recovering}
                  data-testid={`open-other-${op.opId}`}
                  onClick={() => void resolveOpenElsewhere(op, true)}
                >
                  Discard this one and open the other
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  icon="trash"
                  disabled={recovering}
                  data-testid={`discard-workout-${op.opId}`}
                  onClick={() => void resolveOpenElsewhere(op, false)}
                >
                  Discard this workout
                </Button>
              </div>
            ) : isUnconfirmedRepeat(op) ? (
              /*
                Recovery would find nothing to review here: the plan has not
                changed, the day was simply already finished. The only way to
                keep this workout is to say it is a second one, and the sets
                logged behind it are waiting on exactly that.
              */
              <div className="grid gap-2" data-testid={`repeat-${op.opId}`}>
                <p className="text-[length:var(--nx-fs-secondary)] leading-snug text-nx-muted">
                  This day was already finished, so the server did not take this start.
                  Keep it as a second workout and it saves with everything you logged;
                  the day still counts once.
                </p>
                <Button
                  size="sm"
                  variant="primary"
                  disabled={recovering}
                  data-testid={`keep-second-${op.opId}`}
                  onClick={() =>
                    void run(async (store) => {
                      if (await keepAsSecondWorkout(store, op.opId))
                        toast("Saving it as a second workout.");
                    })
                  }
                >
                  Keep as a second workout
                </Button>
              </div>
            ) : isRecoverablePlannedStart(op) ? (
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
                  toast("Recovered. Your other changes are saving.");
                  close();
                }}
              />
            ) : null}

            {/* The workout's own two choices above replace discarding this row alone. */}
            {isStartBlockedByOpenSession(op) ? null : confirming === op.opId ? (
              <div
                className="nx-failed-acts"
                data-testid={`discard-confirm-${op.opId}`}
              >
                <p className="nx-field-error w-full" role="alert">
                  {discardWarning(op)}
                </p>
                <Button
                  disabled={recovering}
                  size="sm"
                  variant="danger"
                  icon="trash"
                  data-testid={`discard-confirmed-${op.opId}`}
                  onClick={() => void run((store) => discardOperation(store, op.opId))}
                >
                  Discard permanently
                </Button>
                <Button
                  disabled={recovering}
                  size="sm"
                  variant="ghost"
                  data-testid={`discard-cancel-${op.opId}`}
                  onClick={() => setConfirming(null)}
                >
                  Keep it
                </Button>
              </div>
            ) : (
              <Button
                disabled={recovering}
                size="sm"
                variant="danger"
                icon="trash"
                data-testid={`discard-${op.opId}`}
                onClick={() => setConfirming(op.opId)}
              >
                Discard this change
              </Button>
            )}
          </li>
        ))}
      </ul>

      {error ? (
        <p
          className="nx-field-error"
          role="alert"
          data-testid="failed-operations-error"
        >
          {error}
        </p>
      ) : null}

      <div>
        <Button
          variant="primary"
          icon="reset"
          className="w-full"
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
