import { HttpError } from "@/lib/query/client";
import { fetchJson } from "@/lib/query/fetch-json";
import {
  BATCH_FILL_BYTES,
  MAX_BATCH_OPERATIONS,
  operationBatchResponseSchema,
  type OperationBatchResponse,
} from "@/lib/workouts/operation-batch";
import type { WorkoutOperation } from "@/lib/workouts/operations";
import { serializedJsonBytes } from "@/lib/workouts/payload-limits";
import type { WorkoutSnapshotPayload } from "@/lib/workouts/snapshot";

import { type OfflineDb, type PendingOp } from "./db";
import {
  fetchWorkoutSnapshot,
  refreshSnapshot,
  subscribeToSnapshotCommits,
} from "./snapshot-refresh";
import {
  discardOperation,
  discardQueueGroup,
  listAllOps,
  listGroupOps,
  listQueueGroups,
  markFailed,
  markRetryable,
  markSending,
  markSendingRun,
  reclaimStuckSends,
  releaseSending,
  removeOp,
  retryFailedOperations,
  toOperation,
} from "./queue";
import { deriveSyncStatus, type SyncStatus } from "./sync-status";
import { webLocksLiveness, type SenderLiveness } from "./sender-liveness";
import { newOperationId } from "./uuid";
import { QUEUE_OWNER_HEADER } from "./queue-owner";
import {
  RequestCancelledError,
  requestDeadlineMs,
  runWithDeadline,
} from "./request-deadline";

/**
 * The sync engine (docs/OFFLINE_SYNC.md §5, §6).
 *
 * Owns exactly three things the queue module deliberately does not: when to
 * send, what a status code means, and how long to wait before trying again.
 *
 * Everything it touches from outside — the network, the clock, connectivity — is
 * injected, because every interesting behaviour here is a branch on one of them.
 * A drain tested against a mocked `fetch` proves the branches and nothing about
 * the contract, so the integration suite injects a `postOperation` that calls the
 * real Route Handler over real Postgres instead.
 */

/** §6's ladder: 1s, 2s, 4s … capped. Per group, in memory only (§2). */
const BASE_BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS = 30_000;

/**
 * How long to wait after `failureCount` consecutive retryable failures.
 *
 * Pure and exported so the ladder is provable on its own. The alternative —
 * inferring it by advancing a fake clock and watching for a request — makes the
 * assertion depend on IndexedDB's scheduler settling inside the same tick, which
 * is a property of the test harness rather than of the backoff.
 */
export function backoffDelayMs(failureCount: number): number {
  const exponent = Math.max(0, failureCount - 1);
  return Math.min(BASE_BACKOFF_MS * 2 ** exponent, MAX_BACKOFF_MS);
}

/**
 * The 4xx codes that mean "ask again", not "never".
 *
 * §6 maps every 4xx to permanent failure, which is correct for the codes the
 * appliers actually produce — a 404 or a 409 will not resolve itself. These two
 * are different in kind: both are the server saying it could not deal with the
 * request *now*. `POST /api/workouts/ops` is rate limited, far above what a
 * burst drain sends, and a proxy in front of it may limit too; treating a 429
 * as permanent would park a real logged workout as unrecoverable.
 */
const RETRYABLE_CLIENT_STATUSES = new Set([408, 429]);

/** The operations that belong to a workout, as opposed to a check-in or a pain flag. */
const SESSION_OPERATION_KINDS: ReadonlySet<string> = new Set([
  "start_session",
  "complete_set",
  "edit_set",
  "add_set",
  "remove_set",
  "substitute_exercise",
  "finish_session",
  "abandon_session",
]);

export type SyncEngineState = {
  /** False until IndexedDB has been read at least once. */
  initialized: boolean;
  status: SyncStatus;
  /** Every queued row, whatever its status — the Today badge's count (§8). */
  pendingCount: number;
  /** How many of those the server refused and parked until someone retries or discards them. */
  failedCount: number;
  /** A 401 or 403 halted the drain; a passkey re-login has to clear it. */
  reauthRequired: boolean;
  reachable: boolean;
  /**
   * The drain delivered work but the refresh that should follow it did not
   * land, so the copy on this phone predates what the server now holds. Clears
   * as soon as any refresh commits, whoever ran it.
   */
  snapshotStale: boolean;
  /**
   * How many refreshes the drain itself has committed since this engine
   * started. A screen that saw the queue fill reads the difference to know the
   * drain has already put the server's answer on disk, and so has no reason to
   * ask for it a second time when the queue empties.
   */
  drainRefreshes: number;
};

/** Called after every queue change with the state and the rows it was read from. */
export type SyncListener = (state: SyncEngineState, ops: PendingOp[]) => void;

export type DrainOutcome = {
  /** Operations the server accepted and that are no longer on the phone. */
  sent: number;
  reauthRequired: boolean;
  /** Groups holding an operation the server will not accept. */
  failedGroups: string[];
  /** Groups halted by something worth retrying. */
  retryGroups: string[];
};

/**
 * What the engine hands every request it makes. The signal aborts at the
 * request's deadline and when the engine is stopped; a request that honours it
 * (`fetch` does, body read included) is cut off there. One that ignores it is
 * abandoned by the engine all the same.
 */
export type RequestOptions = { signal: AbortSignal };

export type SyncEngineOptions = {
  db: OfflineDb;
  /** Immutable owner of the per-user database, required for real network sends. */
  queueOwnerId?: string;
  /**
   * Delivers one operation. Resolves on 2xx, throws `HttpError` otherwise; the
   * resolved value is ignored — see `refreshSnapshot`.
   */
  postOperation?: (
    operation: WorkoutOperation,
    options: RequestOptions,
  ) => Promise<unknown>;
  /**
   * Delivers several operations of one group in one request, and answers how
   * many were applied and which one stopped it. Left out, every operation goes
   * through `postOperation` one at a time — which is also what the engine falls
   * back to when the server turns out to have no batch route. The default, when
   * the engine delivers over the network itself, is `POST /api/workouts/ops/batch`.
   */
  postOperations?: (
    operations: WorkoutOperation[],
    options: RequestOptions,
  ) => Promise<OperationBatchResponse>;
  /** Returns the raw snapshot response; validated here, not by the caller. */
  fetchSnapshot?: (options: RequestOptions) => Promise<unknown>;
  isOnline?: () => boolean;
  now?: () => number;
  /**
   * Tells a queue row another runtime is sending from one it left behind when it
   * died. Defaults to Web Locks; tests name the runtimes they want alive.
   */
  senderLiveness?: SenderLiveness;
};

type GroupHalt = "failed" | "retry" | "reauth" | null;

type Ready = { op: PendingOp; operation: WorkoutOperation };

type Sendable =
  | { state: "gone" }
  | { state: "halt"; halt: Exclude<GroupHalt, null> }
  | ({ state: "ready" } & Ready);

type SendResult = {
  sent: number;
  halt: GroupHalt;
  /** The batch route is not there; start this run again, one at a time. */
  resend: boolean;
};

const defaultPostOperation =
  (queueOwnerId: string) =>
  (operation: WorkoutOperation, { signal }: RequestOptions): Promise<unknown> =>
    fetchJson<unknown>("/api/workouts/ops", {
      method: "POST",
      headers: { [QUEUE_OWNER_HEADER]: queueOwnerId },
      body: JSON.stringify(operation),
      signal,
    });

const defaultPostOperations =
  (queueOwnerId: string) =>
  async (
    operations: WorkoutOperation[],
    { signal }: RequestOptions,
  ): Promise<OperationBatchResponse> => {
    const body = await fetchJson<unknown>("/api/workouts/ops/batch", {
      method: "POST",
      headers: { [QUEUE_OWNER_HEADER]: queueOwnerId },
      body: JSON.stringify({ operations }),
      signal,
    });

    const parsed = operationBatchResponseSchema.safeParse(body);
    if (!parsed.success) {
      // Something answered 200 that is not this route — a proxy's page, say.
      // Retryable: nothing says whether any operation was applied, and the
      // ledger makes sending them again harmless.
      throw new HttpError(502, "The server's answer to a batch could not be read.");
    }
    return parsed.data;
  };

/** UTF-8 length of a string that is well-formed JSON text, without encoding it. */
function utf8Length(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index += 1) {
    const unit = text.charCodeAt(index);
    if (unit < 0x80) bytes += 1;
    else if (unit < 0x800) bytes += 2;
    else if (unit >= 0xd800 && unit <= 0xdbff) {
      // A surrogate pair is one four-byte character; JSON text has no lone ones.
      bytes += 4;
      index += 1;
    } else bytes += 3;
  }
  return bytes;
}

/**
 * The body length a single send gives its deadline.
 *
 * Only a workout start can be longer than the base allowance: every other
 * operation is capped at the allowance when it is queued
 * (`MAX_WORKOUT_MUTATION_BYTES`), so measuring it would buy nothing and a send
 * of one pays no more than before. A start is up to 24 MiB, so it is counted in
 * one pass over its JSON text rather than encoded into a second buffer of that
 * size just to read its length.
 */
function singleUploadBytes(operation: WorkoutOperation): number {
  return operation.kind === "start_session" ? utf8Length(JSON.stringify(operation)) : 0;
}

const defaultFetchSnapshot = (
  queueOwnerId: string,
  { signal }: RequestOptions,
): Promise<unknown> => fetchWorkoutSnapshot(queueOwnerId, signal);

/**
 * `navigator.onLine` where there is a navigator.
 *
 * The research is blunt that this signal lies, especially on iOS Safari, which
 * is why §5 wires several redundant triggers and why §8 folds it together with
 * "the last attempt failed at the network layer" rather than trusting it alone.
 */
const defaultIsOnline = (): boolean =>
  typeof navigator === "undefined" ? true : navigator.onLine;

export class SyncEngine {
  private readonly db: OfflineDb;
  private readonly postOperation: NonNullable<SyncEngineOptions["postOperation"]>;
  /** Null when this engine was given no way to batch; see `SyncEngineOptions`. */
  private readonly postOperations: SyncEngineOptions["postOperations"] | null;
  /**
   * The server answered the batch route with "no such route" — an older
   * deployment. Remembered for the life of this engine so each drain does not
   * spend a request finding that out again; a reload asks afresh.
   */
  private batchUnavailable = false;
  /**
   * The server refused a batch request itself for another reason (a 400 or a 413
   * from the envelope or a proxy). Cleared at the start of each drain: one odd
   * answer costs that drain its batching, not the engine's life.
   */
  private batchRefusedThisDrain = false;
  private readonly fetchSnapshot: NonNullable<SyncEngineOptions["fetchSnapshot"]>;
  private readonly isOnline: () => boolean;
  private readonly now: () => number;
  /**
   * Names this runtime on every row it marks as sending, so a drain in another
   * tab can tell a request genuinely open here from one a killed app left behind.
   */
  private readonly sendOwner = newOperationId();
  private readonly liveness: SenderLiveness;
  private announced: Promise<void> | null = null;

  private readonly listeners = new Set<SyncListener>();

  /** Consecutive retryable failures per group. Drives the delay only. */
  private readonly failures = new Map<string, number>();

  /**
   * Aborted by `stop()` to cancel what is on the wire, then replaced, so a later
   * `start()` begins with a signal that has not fired.
   */
  private stopper = new AbortController();

  private inFlight: Promise<DrainOutcome> | null = null;
  private rerunRequested = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private armedDelayMs = 0;

  private reauthRequired = false;
  /** The other half of §8's Offline condition; a send or a trigger clears it. */
  private networkFailed = false;
  /** See `SyncEngineState.snapshotStale`. */
  private snapshotStale = false;
  /** See `SyncEngineState.drainRefreshes`. */
  private drainRefreshes = 0;

  private state: SyncEngineState = {
    initialized: false,
    status: "saved",
    pendingCount: 0,
    failedCount: 0,
    reauthRequired: false,
    reachable: true,
    snapshotStale: false,
    drainRefreshes: 0,
  };

  constructor(options: SyncEngineOptions) {
    this.db = options.db;
    if ((!options.postOperation || !options.fetchSnapshot) && !options.queueOwnerId) {
      throw new Error("A queue owner is required for network delivery.");
    }

    if (options.postOperation) {
      this.postOperation = options.postOperation;
    } else {
      this.postOperation = defaultPostOperation(options.queueOwnerId!);
    }
    this.postOperations =
      options.postOperations ??
      (options.postOperation ? null : defaultPostOperations(options.queueOwnerId!));
    this.fetchSnapshot =
      options.fetchSnapshot ??
      ((request) => defaultFetchSnapshot(options.queueOwnerId!, request));
    this.isOnline = options.isOnline ?? defaultIsOnline;
    this.now = options.now ?? (() => Date.now());
    this.liveness = options.senderLiveness ?? webLocksLiveness;
  }

  getState(): SyncEngineState {
    return this.state;
  }

  subscribe(listener: SyncListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Registers §5's triggers and returns the function that removes them.
   *
   * Redundant on purpose: no single connectivity signal is trusted, so a
   * reconnect, a return to the foreground and a route mount all ask
   * independently. A missed one costs nothing because the next one is close
   * behind; relying on any single one is what strands a queue.
   */
  start(): () => void {
    this.inBackground(this.refreshState());

    if (typeof window === "undefined") return () => {};

    const onOnline = () => this.inBackground(this.triggerDrain());
    // Nothing to send while offline, but the screens marking what needs a
    // connection should hear about it now, not at the next write.
    const onOffline = () => this.inBackground(this.refreshState());
    const onVisibility = () => {
      if (!document.hidden) this.inBackground(this.triggerDrain());
    };

    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    document.addEventListener("visibilitychange", onVisibility);

    // Any committed refresh — the screen's own, another tab's, a retry here —
    // makes the copy current, so a stale flag has nothing left to say.
    const unsubscribe = subscribeToSnapshotCommits(this.db.name, () => {
      if (!this.snapshotStale) return;
      this.snapshotStale = false;
      this.inBackground(this.notify());
    });

    this.inBackground(this.triggerDrain());

    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      document.removeEventListener("visibilitychange", onVisibility);
      unsubscribe();
      this.stop();
    };
  }

  /**
   * Starts an attempt nobody is waiting on, without letting it become an
   * unhandled rejection.
   *
   * Every caller here is a place where the result genuinely does not matter to
   * anyone: an event listener, a scheduled retry, the drain that follows a
   * discard. The attempt can still fail for reasons that have nothing to do with
   * the server — a storage quota, a database closed underneath it — and a bare
   * `void` on a rejecting promise takes that to the top level, where it can trip
   * a global error handler over something the next trigger simply retries.
   *
   * A caller that awaits `drain()` still sees the rejection. This only covers the
   * callers that cannot.
   */
  private inBackground(attempt: Promise<unknown>): void {
    void attempt.catch((error: unknown) => {
      console.warn("A background sync attempt failed; it will be retried.", error);
    });
  }

  /**
   * Disarms the scheduled retry, forgets the ladder, and cancels what is on the
   * wire.
   *
   * Separate from `start`'s cleanup because an engine can arm a timer without
   * ever having been started — a single `drain()` that meets a 5xx is enough.
   * Left armed, that timer outlives whatever owned the engine and eventually
   * fires a drain at a database nobody is holding open any more.
   *
   * A request cancelled here puts its rows back as they were — no attempt, no
   * error, no backoff — and the sweep that sent it ends without moving on to
   * another group or arming a retry. The same holds for a request the sweep was
   * about to make: it is bound to the sweep's own signal, so a stop that lands
   * just before it still cancels it. A re-sweep requested before the stop is
   * dropped with the rest. The server may already have applied a cancelled
   * request; the next drain re-sends it under the same operation id. The engine
   * itself is not spent: a `start()` or `drain()` after the stop runs normally.
   */
  stop(): void {
    this.cancelTimer();
    this.failures.clear();
    this.rerunRequested = false;

    const stopped = this.stopper;
    this.stopper = new AbortController();
    stopped.abort();
  }

  /**
   * One request to the server, bounded by its deadline and by `cancel`.
   *
   * `cancel` is the stopper of the sweep making the request, passed in rather
   * than read from the engine: `stop()` replaces the engine's stopper, so a
   * request that asked for the current one after a stop landed would run on the
   * fresh, un-aborted signal and could no longer be cancelled.
   *
   * `bodyBytes` lengthens the deadline for a large upload only; see
   * `requestDeadlineMs`.
   */
  private request<T>(
    cancel: AbortSignal,
    bodyBytes: number,
    work: (options: RequestOptions) => Promise<T>,
  ): Promise<T> {
    return runWithDeadline((signal) => work({ signal }), {
      deadlineMs: requestDeadlineMs(bodyBytes),
      cancel,
    });
  }

  /**
   * A trigger event (§5): try now, and forget the accumulated backoff.
   *
   * §6 says the ladder resets on any trigger or explicit retry. A real
   * connectivity change or a user putting the app back in front of their face is
   * new information — waiting out a delay that was armed while the phone was in
   * a lift would be obtuse.
   */
  triggerDrain(): Promise<DrainOutcome> {
    this.cancelTimer();
    this.failures.clear();
    this.networkFailed = false;
    return this.drain();
  }

  /**
   * Drains without disturbing the backoff ladder.
   *
   * This is the call that follows an enqueue (§4 step 4). It still attempts
   * immediately — backoff gates only the engine's own scheduled retry, never a
   * drain someone asked for — but a set logged during a network outage must not
   * reset the ladder, or a user tapping through an offline workout would have the
   * app retrying every second for the whole session.
   */
  drain(): Promise<DrainOutcome> {
    if (this.inFlight) {
      // Work may have been queued past the point this run already swept.
      this.rerunRequested = true;
      return this.inFlight;
    }

    this.inFlight = this.runUntilQuiet();
    return this.inFlight;
  }

  /** Manual retry (§11): un-park what failed, forget the backoff, send. */
  async retry(queueGroup?: string): Promise<DrainOutcome> {
    await retryFailedOperations(this.db, queueGroup);
    return this.triggerDrain();
  }

  /** Called once a passkey re-login succeeded; the queue was never failed. */
  markReauthenticated(): Promise<DrainOutcome> {
    this.reauthRequired = false;
    return this.triggerDrain();
  }

  /**
   * §11's escape hatch. Returns the discarded row so the caller can show and
   * export the payload before it is gone — this layer never destroys work
   * silently.
   */
  async discard(opId: string): Promise<PendingOp | null> {
    const discarded = await discardOperation(this.db, opId);
    if (discarded) {
      this.failures.delete(discarded.queueGroup);
      await this.forgetNetworkFailureIfQueueEmpty();
      await this.notify();
      // The operations behind it were blocked by it, not by anything of their own.
      this.inBackground(this.drain());
    }
    return discarded;
  }

  /** Abandon-session-locally: the same bargain for a whole group. */
  async discardGroup(queueGroup: string): Promise<PendingOp[]> {
    const discarded = await discardQueueGroup(this.db, queueGroup);
    if (discarded.length > 0) {
      this.failures.delete(queueGroup);
      await this.forgetNetworkFailureIfQueueEmpty();
      await this.notify();
      this.inBackground(this.drain());
    }
    return discarded;
  }

  /**
   * A network failure is remembered against the work that hit it. Once the
   * lifter has discarded all of that work there is nothing left to try, and
   * no request will come along to clear the flag, so it would otherwise keep
   * the app reporting the server out of reach until a reload.
   */
  private async forgetNetworkFailureIfQueueEmpty(): Promise<void> {
    if ((await listAllOps(this.db)).length === 0) this.networkFailed = false;
  }

  /**
   * Replaces the offline read cache from the server (§2).
   *
   * This is also §6's "merge the server's answer into the snapshot", done by
   * re-reading rather than by merging. Every id in an operation's result was
   * minted by this client, so a merge would mostly reconstruct what the phone
   * already knows while risking a snapshot half from before the write and half
   * from after. The server is authoritative and §2 overwrites the snapshot
   * wholesale anyway, so one read after a productive drain is both simpler and
   * more correct.
   *
   * Returns null when the response cannot be validated, and when a newer
   * request overtook this one. A snapshot is a cache; refusing to persist a
   * shape we do not understand — or one that is already out of date by the time
   * it lands — keeps the offline cold start rendering the last good copy
   * instead of a broken or older one.
   *
   * The fetch, the validation and the write belong to `snapshot-refresh.ts`,
   * which every refresh origin shares: this one, the live query, and the manual
   * control on Today. What stays here is WHEN a drain refreshes — after each
   * productive group, whatever unrelated groups are doing.
   */
  async refreshSnapshot(): Promise<WorkoutSnapshotPayload | null> {
    const result = await refreshSnapshot({
      db: this.db,
      fetchSnapshot: () => this.request(this.stopper.signal, 0, this.fetchSnapshot),
      now: this.now,
    });

    return result.status === "committed" ? result.snapshot : null;
  }

  /**
   * The refresh that follows a productive drain, with its outcome kept.
   *
   * A failure or an unreadable answer marks the copy stale; a commit clears it.
   * Being overtaken says nothing either way, because the request that overtook
   * it decides. Returns whether the copy is now known to be current.
   */
  private async refreshAfterDrain(cancel: AbortSignal): Promise<boolean> {
    try {
      const result = await refreshSnapshot({
        db: this.db,
        fetchSnapshot: () => this.request(cancel, 0, this.fetchSnapshot),
        now: this.now,
      });

      if (result.status === "invalid") {
        this.snapshotStale = true;
        return false;
      }
      if (result.status === "committed") {
        this.snapshotStale = false;
        this.drainRefreshes += 1;
      }
      return result.status === "committed";
    } catch {
      this.snapshotStale = true;
      return false;
    }
  }

  /**
   * Whether a drain is unwinding right now.
   *
   * Published for the manual refresh on Today and for nothing else: that
   * control would otherwise race a drain that is about to refresh the snapshot
   * itself. The ordinary triggers deliberately do not consult it — a queue
   * that is busy is not a reason to stop reading.
   */
  isDraining(): boolean {
    return this.inFlight !== null;
  }

  /**
   * Sweeps until a sweep completes with nothing new having arrived.
   *
   * A drain running while the user taps another set would otherwise leave that
   * set for the next trigger, because this sweep had already passed its group.
   *
   * The `finally` clears the in-flight handle synchronously, in the same
   * microtask as the loop's final false condition. That is the point: with any
   * await between the two, a `drain()` landing in the gap would set
   * `rerunRequested` on a loop that has already exited and its work would sit
   * there unsent.
   */
  private async runUntilQuiet(): Promise<DrainOutcome> {
    try {
      let outcome = await this.runOnce();

      while (this.rerunRequested) {
        this.rerunRequested = false;
        const next = await this.runOnce();
        outcome = {
          sent: outcome.sent + next.sent,
          reauthRequired: next.reauthRequired,
          failedGroups: next.failedGroups,
          retryGroups: next.retryGroups,
        };
      }

      return outcome;
    } finally {
      this.inFlight = null;
    }
  }

  /**
   * Announces this runtime, then takes back the rows a send left at `sending`.
   *
   * Announced before anything is marked as sending, so a runtime that finds a row
   * stamped with this owner can tell this one is alive. When the Web Locks the
   * announcement and the liveness read rely on fail, the drain goes on without
   * them: a row of another runtime then reads as old only by its age, which is the
   * rule the queue had before owners existed. A failed announcement is forgotten
   * rather than kept, so the next drain tries it again.
   */
  private async reclaimStranded(): Promise<void> {
    let live: ReadonlySet<string> | undefined;

    try {
      this.announced ??= this.liveness.announce(this.sendOwner);
      await this.announced;
      live = await this.liveness.liveOwners();
    } catch (error) {
      this.announced = null;
      console.warn(
        "Could not tell which other tabs are sending; using age alone.",
        error,
      );
    }

    await reclaimStuckSends(this.db, this.now(), this.sendOwner, live);
  }

  private async runOnce(): Promise<DrainOutcome> {
    if (this.reauthRequired) {
      await this.notify();
      return {
        sent: 0,
        reauthRequired: true,
        failedGroups: [],
        retryGroups: [],
      };
    }

    this.batchRefusedThisDrain = false;
    const stopper = this.stopper;

    await this.reclaimStranded();

    const failedGroups: string[] = [];
    const retryGroups: string[] = [];
    let sent = 0;
    // A refresh that failed in an earlier pass; this pass owes it another try.
    const owedRefresh = this.snapshotStale;
    let attempted = false;

    // An earlier group parked or backing off while it still holds a session the
    // server has open. Only one session per person can be active, so a later
    // group that begins another would be refused for it and parked, and then
    // need a person to retry once the earlier one clears.
    let sessionHeldOpen = false;

    for (const group of await listQueueGroups(this.db)) {
      if (stopper.signal.aborted) break;
      if (sessionHeldOpen && (await this.beginsSession(group))) continue;

      const result = await this.drainGroup(group, stopper.signal);
      sent += result.sent;

      if (result.sent > 0 && result.halt === null) {
        // A stale cache is not a drain failure — the group reached the
        // server, and an independent group must still get its turn.
        attempted = true;
        await this.refreshAfterDrain(stopper.signal);
      }

      if (result.halt === "reauth") {
        // Authentication is not per group. Nothing else can succeed either.
        break;
      }
      if (result.halt === "failed") failedGroups.push(group);
      if (result.halt === "retry") retryGroups.push(group);
      if (result.halt !== null && (await this.holdsSession(group)))
        sessionHeldOpen = true;
    }

    // A refresh that failed after an earlier drain is retried by the next
    // trigger of any kind, not only by one that happens to send something:
    // nothing else would ever ask again, and the phone would keep a plan the
    // server has since moved past. Once per pass, so a failing server is asked
    // at the pace of the triggers rather than in a loop.
    if (owedRefresh && !attempted && this.isOnline() && !stopper.signal.aborted) {
      await this.refreshAfterDrain(stopper.signal);
    }

    // A sweep that was stopped leaves no timer behind: whoever stopped the
    // engine owns what happens next, and a retry armed here would outlive them.
    if (!stopper.signal.aborted) this.armBackoff(retryGroups);

    await this.notify();

    return { sent, reauthRequired: this.reauthRequired, failedGroups, retryGroups };
  }

  /** The group's next operation opens a workout, so it needs no session open. */
  private async beginsSession(queueGroup: string): Promise<boolean> {
    const [next] = await listGroupOps(this.db, queueGroup);
    return next?.kind === "start_session";
  }

  /** The group still carries work for a workout, so the server may hold it open. */
  private async holdsSession(queueGroup: string): Promise<boolean> {
    const ops = await listGroupOps(this.db, queueGroup);
    return ops.some((op) => SESSION_OPERATION_KINDS.has(op.kind));
  }

  /**
   * Sends one group's operations in `seq` order, stopping at the first failure.
   *
   * Stopping rather than skipping ahead is §6's ordering guarantee: an `edit_set`
   * can depend on the `complete_set` before it having applied, so sending past a
   * hole would write the session's history out of order. Groups are independent
   * of each other, which is why one parked session does not silence another.
   *
   * Operations waiting together are sent together where the server can take
   * them (`sendBatch`), and one at a time where it cannot or there is only one.
   * Either way they leave the queue in the same order and for the same reasons.
   */
  private async drainGroup(
    queueGroup: string,
    cancel: AbortSignal,
  ): Promise<{ sent: number; halt: GroupHalt }> {
    let sent = 0;
    const listed = await listGroupOps(this.db, queueGroup);
    let cursor = 0;

    while (cursor < listed.length) {
      if (cancel.aborted) return { sent, halt: "retry" };

      const at = cursor;
      cursor += 1;

      const head = await this.readSendable(listed[at]!.seq);
      if (head.state === "gone") continue;
      if (head.state === "halt") return { sent, halt: head.halt };

      const run: Ready[] = [head];
      if (this.canBatch(head.operation)) {
        let bytes = serializedJsonBytes(head.operation);

        while (cursor < listed.length && run.length < MAX_BATCH_OPERATIONS) {
          const next = await this.peekSendable(listed[cursor]!.seq);
          if (next === null || !this.canBatch(next.operation)) break;

          bytes += serializedJsonBytes(next.operation);
          if (bytes > BATCH_FILL_BYTES) break;

          run.push(next);
          cursor += 1;
        }
      }

      const result =
        run.length > 1
          ? await this.sendBatch(queueGroup, run, cancel)
          : await this.sendSingle(queueGroup, head, cancel);

      sent += result.sent;
      if (result.halt !== null) return { sent, halt: result.halt };
      // The batch route is missing: the same operations again, one by one.
      if (result.resend) cursor = at;
    }

    return { sent, halt: null };
  }

  /** Whether the server can be asked to take this operation in a batch. */
  private canBatch(operation: WorkoutOperation): boolean {
    // A start can be tens of megabytes and has its own allowance on the single
    // route; the batch route refuses it outright.
    return (
      this.postOperations !== null &&
      !this.batchUnavailable &&
      !this.batchRefusedThisDrain &&
      operation.kind !== "start_session"
    );
  }

  /**
   * The next row of a group as the drain should treat it, with the side effects
   * a row that can never be sent has: it is parked, not dropped (§11).
   *
   * Re-read rather than trusting the listing. Sending takes as long as a
   * request, and the queue is writable throughout: the user can discard an entry
   * from the sync sheet, and a second runtime can claim one. Deciding from the
   * snapshot taken before the loop began would mean acting on what was true a
   * request ago.
   */
  private async readSendable(seq: number): Promise<Sendable> {
    const op = await this.db.pendingOps.get(seq);

    // Discarded while this drain was running (§11). Deliberately gone.
    if (!op) return { state: "gone" };

    // A parked operation blocks everything behind it until a person acts.
    if (op.status === "failed") return { state: "halt", halt: "failed" };

    /**
     * §6: never send something already in flight.
     *
     * `runOnce` has just reclaimed every `sending` row this runtime stranded,
     * so reaching one here means another runtime — a second tab beside the
     * installed app — has a request open for it. Halting rather than skipping
     * ahead keeps this group in order; the operation is retried on a later
     * trigger, by whichever runtime gets there first.
     */
    if (op.status === "sending") return { state: "halt", halt: "retry" };

    try {
      return { state: "ready", op, operation: toOperation(op) };
    } catch {
      // A stored row this build can no longer validate. Park it rather than
      // posting something the server will certainly refuse — and rather than
      // dropping it, because §11 forbids losing work silently.
      await markFailed(this.db, op.seq, {
        error: "This change can't be read by this version of the app.",
        now: this.now(),
      });
      return { state: "halt", halt: "failed" };
    }
  }

  /**
   * The same read for a row that may join a batch, with no side effects: one it
   * would have to park, claim or skip simply ends the batch, and the loop meets
   * it next with `readSendable`'s full treatment.
   */
  private async peekSendable(
    seq: number,
  ): Promise<{ op: PendingOp; operation: WorkoutOperation } | null> {
    const op = await this.db.pendingOps.get(seq);
    if (!op || op.status !== "pending") return null;

    try {
      return { op, operation: toOperation(op) };
    } catch {
      return null;
    }
  }

  /** One operation in one request. `claimed` when its row is already marked as sending. */
  private async sendSingle(
    queueGroup: string,
    ready: Ready,
    cancel: AbortSignal,
    claimed = false,
  ): Promise<SendResult> {
    const { op, operation } = ready;

    if (!claimed) {
      await markSending(this.db, op.seq, { owner: this.sendOwner, now: this.now() });
    }
    await this.notify();

    try {
      await this.request(cancel, singleUploadBytes(operation), (options) =>
        this.postOperation(operation, options),
      );
    } catch (error) {
      if (error instanceof RequestCancelledError) {
        await releaseSending(this.db, [op.seq], this.sendOwner);
        return { sent: 0, halt: "retry", resend: false };
      }
      return { sent: 0, halt: await this.classifyFailure(error, op), resend: false };
    }

    await removeOp(this.db, op.seq);
    this.failures.delete(queueGroup);
    this.networkFailed = false;

    return { sent: 1, halt: null, resend: false };
  }

  /**
   * One request for a run of operations, applied in order and stopped at the
   * first the server does not apply.
   *
   * Every row is claimed before the request and each ends the way a single send
   * would have ended it: the applied ones are removed, the one the server
   * stopped at is classified by the status and code it reported (the same
   * branches as `classifyFailure`), and the ones behind it go back to waiting
   * untouched — they were never looked at, so they carry no attempt and no error.
   */
  private async sendBatch(
    queueGroup: string,
    run: Ready[],
    cancel: AbortSignal,
  ): Promise<SendResult> {
    const claimed = await markSendingRun(
      this.db,
      run.map((entry) => entry.op.seq),
      { owner: this.sendOwner, now: this.now() },
    );

    // Another runtime got to the front of the group first.
    if (claimed === 0) return { sent: 0, halt: "retry", resend: false };

    const sending = run.slice(0, claimed);
    const result =
      sending.length === 1
        ? await this.sendSingle(queueGroup, sending[0]!, cancel, true)
        : await this.sendClaimed(queueGroup, sending, cancel);

    // Only part of the run could be claimed: another runtime holds the row after
    // it. The group stops there rather than carrying on past a row nobody here
    // has sent, which would write the session out of order.
    return claimed < run.length && result.halt === null && !result.resend
      ? { ...result, halt: "retry" }
      : result;
  }

  private async sendClaimed(
    queueGroup: string,
    sending: Ready[],
    cancel: AbortSignal,
  ): Promise<SendResult> {
    await this.notify();

    let outcome: OperationBatchResponse;
    try {
      const operations = sending.map((entry) => entry.operation);
      outcome = await this.request(cancel, serializedJsonBytes(operations), (options) =>
        this.postOperations!(operations, options),
      );
    } catch (error) {
      return this.settleBatchFailure(error, sending);
    }

    const applied = this.appliedPrefix(outcome, sending);
    if (applied === null) {
      return this.settleBatchFailure(
        new HttpError(502, "The server's answer to a batch did not match it."),
        sending,
      );
    }

    for (const entry of sending.slice(0, applied)) {
      await removeOp(this.db, entry.op.seq);
    }
    if (applied > 0) {
      this.failures.delete(queueGroup);
      this.networkFailed = false;
    }

    if (outcome.stopped === null) return { sent: applied, halt: null, resend: false };

    const stoppedAt = sending[applied]!;
    await releaseSending(
      this.db,
      sending.slice(applied + 1).map((entry) => entry.op.seq),
      this.sendOwner,
    );

    const halt = await this.classifyFailure(
      new HttpError(
        outcome.stopped.status,
        outcome.stopped.message,
        outcome.stopped.code,
      ),
      stoppedAt.op,
    );

    return { sent: applied, halt, resend: false };
  }

  /**
   * How many leading operations the server says it applied, or null when its
   * answer does not describe this batch (a different order, more than was sent).
   * Trusting a count that does not line up would delete rows the server never saw.
   */
  private appliedPrefix(outcome: OperationBatchResponse, sent: Ready[]): number | null {
    const { applied, stopped } = outcome;

    // Everything applied means nothing stopped it, and a stop has to name a
    // place inside the batch.
    if (
      stopped === null ? applied.length !== sent.length : applied.length >= sent.length
    ) {
      return null;
    }

    for (const [index, entry] of applied.entries()) {
      if (entry.operationId !== sent[index]!.op.opId) return null;
    }

    // An id of "" is the server saying the entry had none it could read.
    if (
      stopped !== null &&
      stopped.operationId !== "" &&
      stopped.operationId !== sent[applied.length]!.op.opId
    ) {
      return null;
    }

    return outcome.applied.length;
  }

  /**
   * The request as a whole failed, so the server decided none of the operations.
   *
   * A 404 or 405 is a deployment with no batch route, which holds for the life
   * of the engine. Any other refusal of the request itself (a 400 or 413 for its
   * envelope) says the batch, not an operation in it, was the problem, which may
   * be a proxy's one-off, so it holds for this drain only. Both send the rows
   * again one at a time, where each is judged on its own. Authentication, throttling, server errors
   * and a missing network are about the whole drain and are classified against
   * the first operation, as they always were; the rest go back to waiting.
   */
  private async settleBatchFailure(
    error: unknown,
    sending: Ready[],
  ): Promise<SendResult> {
    const seqs = sending.map((entry) => entry.op.seq);

    if (error instanceof RequestCancelledError) {
      await releaseSending(this.db, seqs, this.sendOwner);
      return { sent: 0, halt: "retry", resend: false };
    }

    if (
      error instanceof HttpError &&
      error.status >= 400 &&
      error.status < 500 &&
      error.status !== 401 &&
      error.status !== 403 &&
      !RETRYABLE_CLIENT_STATUSES.has(error.status)
    ) {
      if (error.status === 404 || error.status === 405) {
        this.batchUnavailable = true;
      } else {
        this.batchRefusedThisDrain = true;
      }
      await releaseSending(this.db, seqs, this.sendOwner);
      return { sent: 0, halt: null, resend: true };
    }

    await releaseSending(
      this.db,
      sending.slice(1).map((entry) => entry.op.seq),
      this.sendOwner,
    );
    const halt = await this.classifyFailure(error, sending[0]!.op);

    return { sent: 0, halt, resend: false };
  }

  /** §6's status branches, in the order the doc puts them. */
  private async classifyFailure(error: unknown, op: PendingOp): Promise<GroupHalt> {
    const now = this.now();
    // Only the runtime that still holds the claim may decide the row; see `markRetryable`.
    const owner = this.sendOwner;
    const message =
      error instanceof Error ? error.message : "The change could not be saved.";

    if (error instanceof HttpError) {
      if (error.status === 401 || error.status === 403) {
        // Auth expiring is not a failure OF the operation, so it never becomes
        // `failed` (§11) — it waits, and the user is asked for a passkey.
        await markRetryable(this.db, op.seq, { error: message, now, owner });
        this.reauthRequired = true;
        return "reauth";
      }

      if (error.status >= 500 || RETRYABLE_CLIENT_STATUSES.has(error.status)) {
        await markRetryable(this.db, op.seq, { error: message, now, owner });
        return "retry";
      }

      if (error.status >= 400) {
        await markFailed(this.db, op.seq, {
          error: message,
          now,
          code: error.code,
          owner,
        });
        return "failed";
      }

      // Something answered with a status no branch above claims — a 3xx from a
      // proxy, say. Retryable, because a status this code does not understand is
      // not evidence that the write can never succeed. Not `networkFailed`,
      // because the request plainly arrived somewhere.
      await markRetryable(this.db, op.seq, { error: message, now, owner });
      return "retry";
    }

    // No status at all: the request never reached a server, or never came back
    // from one (a request past its deadline reads the same). That, and only
    // that, is what makes §8 report Offline rather than Pending sync.
    this.networkFailed = true;
    await markRetryable(this.db, op.seq, { error: message, now, owner });
    return "retry";
  }

  /**
   * Arms one timer for the soonest group that wants retrying.
   *
   * One timer rather than one per group: a drain sweeps every group anyway, so
   * the earliest deadline is the only one that matters, and stacking timers would
   * have a queue of five stalled sessions firing five redundant drains.
   */
  private armBackoff(retryGroups: string[]): void {
    if (retryGroups.length === 0) return;

    let soonest = MAX_BACKOFF_MS;

    for (const group of retryGroups) {
      const count = (this.failures.get(group) ?? 0) + 1;
      this.failures.set(group, count);
      soonest = Math.min(soonest, backoffDelayMs(count));
    }

    this.scheduleRetry(soonest);
  }

  /**
   * The delay currently armed, or null when no retry is scheduled.
   *
   * Note what this is not: a re-derivation of the ladder. A drain someone asked
   * for — an enqueue, a route mount — can fail while an earlier timer is still
   * pending, and that earlier, sooner timer is deliberately left alone. Climbing
   * the ladder governs how long to wait after each failure; it is not a reason to
   * push back an attempt that was already due.
   */
  pendingRetryDelayMs(): number | null {
    return this.timer === null ? null : this.armedDelayMs;
  }

  /**
   * Consecutive retryable failures recorded for one group.
   *
   * This counter IS the backoff state §6 describes as in-memory only: it decides
   * the next delay, a success clears it, and any trigger event resets it.
   */
  backoffFailureCount(queueGroup: string): number {
    return this.failures.get(queueGroup) ?? 0;
  }

  private scheduleRetry(delayMs: number): void {
    if (this.timer !== null) return;

    this.armedDelayMs = delayMs;
    this.timer = setTimeout(() => {
      this.timer = null;
      // Deliberately `drain`, not `triggerDrain`: the ladder has to keep
      // climbing, or every retry would reset it back to one second.
      this.inBackground(this.drain());
    }, delayMs);
  }

  private cancelTimer(): void {
    if (this.timer === null) return;
    clearTimeout(this.timer);
    this.timer = null;
  }

  /** Recomputes and publishes state; also the initial read on `start`. */
  async refreshState(): Promise<SyncEngineState> {
    return this.notify();
  }

  private async notify(): Promise<SyncEngineState> {
    const ops = await listAllOps(this.db);
    const reachable = this.isOnline() && !this.networkFailed;

    // A new object every time, even when nothing in it changed: a notification
    // is itself information, and a reader holding the previous object (the
    // check-in's "could not re-read" marker) clears on identity.
    this.state = {
      initialized: true,
      status: deriveSyncStatus({ ops, reachable }),
      pendingCount: ops.length,
      failedCount: ops.filter((op) => op.status === "failed").length,
      reauthRequired: this.reauthRequired,
      reachable,
      snapshotStale: this.snapshotStale,
      drainRefreshes: this.drainRefreshes,
    };

    // The rows are handed over so a listener that wants them does not read the
    // same table a second time.
    for (const listener of this.listeners) listener(this.state, ops);

    return this.state;
  }
}

export function createSyncEngine(options: SyncEngineOptions): SyncEngine {
  return new SyncEngine(options);
}
