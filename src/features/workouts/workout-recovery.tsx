"use client";

import { useState } from "react";
import Link from "next/link";
import { Button } from "@/components/nx";
import { activeAccount, assertAccountCurrent } from "@/lib/auth/active-account";
import type { OfflineDb, PendingOp } from "@/lib/offline/db";
import { retryFailedOperations, toOperation } from "@/lib/offline/queue";
import { QUEUE_OWNER_HEADER } from "@/lib/offline/queue-owner";
import type { SyncEngine } from "@/lib/offline/sync-engine";
import { isStaleAccountError } from "@/lib/query/account-fetch";
import { HttpError } from "@/lib/query/client";
import { fetchJson } from "@/lib/query/fetch-json";
import {
  workoutRecoveryPreviewSchema,
  workoutRecoveryResultSchema,
  type RecoveryCandidate,
} from "@/lib/workouts/recovery";
import type { StartSessionOperation } from "@/lib/workouts/operations";

export function isRecoverablePlannedStart(op: PendingOp): boolean {
  try {
    const operation = toOperation(op);
    return (
      op.status === "failed" &&
      operation.kind === "start_session" &&
      operation.payload.cycleId != null &&
      operation.payload.workoutDayId != null
    );
  } catch {
    return false;
  }
}

/** Explicit server approval never edits the queued session tree or its identity. */
export function WorkoutRecovery({
  op,
  db,
  engine,
  queueOwnerId,
  disabled,
  onBusyChange,
  onRecovered,
}: {
  op: PendingOp;
  db: OfflineDb | null;
  engine: SyncEngine | null;
  queueOwnerId: string | null;
  disabled: boolean;
  onBusyChange: (busy: boolean) => void;
  onRecovered: () => void;
}) {
  const [review, setReview] = useState<{
    operation: StartSessionOperation;
    candidates: RecoveryCandidate[];
    alreadyApplied: boolean;
  } | null>(null);
  const [selected, setSelected] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [reauth, setReauth] = useState(false);

  async function currentOperation(): Promise<StartSessionOperation> {
    if (!db || !queueOwnerId)
      throw new Error("Sign in to this workout's account to recover it.");
    const current = await db.pendingOps.where("opId").equals(op.opId).first();
    if (!current || !isRecoverablePlannedStart(current))
      throw new Error(
        "This workout changed while it waited to sync. Close this sheet and review it again.",
      );
    return toOperation(current) as StartSessionOperation;
  }

  async function perform(action: "preview" | "recover") {
    /*
     * These requests are bound by the queue owner's header, which the recovery
     * route checks against the session — so the transport leaves them alone,
     * and this sheet checks the account itself after every wait. The queue it
     * reads and retries belongs to `queueOwnerId` whoever is signed in; what it
     * must not do is show a result, or announce one, to the account that took
     * over while it waited.
     */
    const account = activeAccount();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30_000);
    onBusyChange(true);
    setError(null);
    setReauth(false);
    if (action === "preview") {
      setReview(null);
      setSelected("");
    }
    try {
      const operation = await currentOperation();
      assertAccountCurrent(account);
      if (action === "preview") {
        const response = workoutRecoveryPreviewSchema.parse(
          await fetchJson<unknown>("/api/workouts/recovery", {
            method: "POST",
            signal: controller.signal,
            headers: { [QUEUE_OWNER_HEADER]: queueOwnerId! },
            body: JSON.stringify({ action, operation }),
          }),
        );
        assertAccountCurrent(account);
        if (
          response.alreadyApplied &&
          response.alreadyApplied.entityId !== operation.entityId
        )
          throw new Error(
            "The server returned a different workout. Keep this workout on this phone.",
          );
        setReview({
          operation,
          candidates: response.candidates,
          alreadyApplied: Boolean(response.alreadyApplied),
        });
      } else {
        if (!review || JSON.stringify(operation) !== JSON.stringify(review.operation)) {
          setReview(null);
          setSelected("");
          throw new Error(
            "This workout changed while it waited to sync. Review its original schedule again.",
          );
        }
        if (!review.alreadyApplied) {
          const candidate = review.candidates.find((item) => item.token === selected);
          if (!candidate)
            throw new Error("Choose the original workout schedule first.");
          const result = workoutRecoveryResultSchema.parse(
            await fetchJson("/api/workouts/recovery", {
              method: "POST",
              signal: controller.signal,
              headers: { [QUEUE_OWNER_HEADER]: queueOwnerId! },
              body: JSON.stringify({ action, operation, token: candidate.token }),
            }),
          );
          if (result.entityId !== operation.entityId)
            throw new Error(
              "The server returned a different workout. Keep this workout on this phone.",
            );
        }
        // Server success is durable. Retrying uses the original ledger key, even
        // if the response was lost; subsequent sets drain without being rebuilt.
        // Done even when the account has changed meanwhile: it is the queue
        // owner's own row, and leaving it failed would only ask them again.
        await retryFailedOperations(db!, op.queueGroup);
        await engine?.refreshState();
        assertAccountCurrent(account);
        onRecovered();
        void engine?.triggerDrain().catch(() => undefined);
      }
    } catch (caught) {
      if (isStaleAccountError(caught)) return;
      setReauth(
        caught instanceof HttpError && (caught.status === 401 || caught.status === 403),
      );
      setError(
        caught instanceof Error
          ? caught.message
          : "Recovery couldn't be confirmed. Your workout is still saved on this phone.",
      );
    } finally {
      clearTimeout(timeout);
      onBusyChange(false);
    }
  }

  return (
    <div className="grid gap-3" data-testid={`recovery-${op.opId}`}>
      <Button
        size="sm"
        disabled={disabled || !queueOwnerId || !db}
        onClick={() => void perform("preview")}
      >
        Review original schedule
      </Button>
      {review ? (
        <fieldset disabled={disabled} className="nx-recovery">
          <legend className="nx-stepper-label">Original workout</legend>
          <p className="text-[length:var(--nx-fs-secondary)] leading-snug text-nx-muted">
            Your pending sets will keep their original IDs. Recovery does not change
            your current plan or finish another active workout.
          </p>
          {review.candidates.map((candidate) => (
            <label key={candidate.token} className="nx-recovery-pick">
              <input
                type="radio"
                name={`recovery-schedule-${op.opId}`}
                checked={selected === candidate.token}
                onChange={() => setSelected(candidate.token)}
              />
              <span>
                {candidate.plannedFor} · {candidate.dayName ?? "Workout"}{" "}
                <span className="text-[length:var(--nx-fs-caption)] text-nx-muted">
                  (version {candidate.revision})
                </span>
              </span>
            </label>
          ))}
          {!review.alreadyApplied && review.candidates.length === 0 ? (
            <p
              role="status"
              className="text-[length:var(--nx-fs-secondary)] leading-snug"
            >
              No preserved schedule matches. Keep this workout on this phone; nothing
              has been discarded.
            </p>
          ) : null}
          {review.alreadyApplied ? (
            <p
              role="status"
              className="text-[length:var(--nx-fs-secondary)] leading-snug"
            >
              This start is already saved. Retry its remaining changes.
            </p>
          ) : null}
          <Button
            variant="primary"
            disabled={disabled || (!review.alreadyApplied && !selected)}
            onClick={() => void perform("recover")}
          >
            {review.alreadyApplied ? "Retry remaining changes" : "Confirm recovery"}
          </Button>
        </fieldset>
      ) : null}
      {error ? (
        <p className="nx-field-error" role="alert">
          {error} Your changes are still saved on this phone.
        </p>
      ) : null}
      {reauth ? (
        <Link className="nx-link" href="/login">
          Sign in to this workout’s account
        </Link>
      ) : null}
    </div>
  );
}
