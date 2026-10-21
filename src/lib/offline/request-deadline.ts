/**
 * A deadline for a request the offline queue depends on.
 *
 * Why this exists: a `fetch` that never settles — a captive portal, a radio
 * that dropped without telling the browser, a proxy holding the socket — holds
 * the drain's single in-flight slot for as long as the page lives, and every
 * later drain, backoff retry and reconnect then coalesces behind it. Logged
 * sets would sit on the phone while the app showed "Saving".
 *
 * Built on `AbortController` and `setTimeout`, not on `AbortSignal.timeout` and
 * `AbortSignal.any`: the latter arrived in Safari 17.4, and the app supports
 * installed iOS PWAs from 16.4 (docs/PWA.md), the platform this queue exists
 * for. A plain timer also runs under the fake clocks the tests use.
 */

/**
 * How long one queue request, body included, may take before it is given up on.
 *
 * Long enough for a slow cellular round trip to a server that is applying a
 * write; short enough that a stalled radio frees the queue within one
 * workout rest period rather than never. A give-up is safe to retry: the server
 * applies each operation id once and answers a replay from its ledger.
 */
export const SYNC_REQUEST_DEADLINE_MS = 20_000;

/**
 * Bodies up to this size get the base deadline unchanged; the rest earn more
 * time. The one request that can be large is a workout start (up to 24 MiB),
 * and a flat deadline would make an upload slower than the cap fail on every
 * attempt, which is a worse outcome than a hung request.
 */
const BASE_DEADLINE_BODY_BYTES = 64 * 1024;
/** The slowest upload the allowance assumes, about 1 Mbit/s. */
const ASSUMED_UPLOAD_BYTES_PER_SECOND = 128 * 1024;

/** The deadline for a request whose body is `bodyBytes` long. */
export function requestDeadlineMs(bodyBytes = 0): number {
  const extraBytes = Math.max(0, bodyBytes - BASE_DEADLINE_BODY_BYTES);
  return (
    SYNC_REQUEST_DEADLINE_MS +
    Math.ceil((extraBytes / ASSUMED_UPLOAD_BYTES_PER_SECOND) * 1_000)
  );
}

/** The request took longer than its deadline. Retryable, like a lost connection. */
export class RequestDeadlineError extends Error {
  constructor(readonly deadlineMs: number) {
    super("The server took too long to answer. It will try again.");
    this.name = "RequestDeadlineError";
  }
}

/** The caller withdrew the request (the engine was stopped). Not a failure of the operation. */
export class RequestCancelledError extends Error {
  constructor() {
    super("The request was cancelled.");
    this.name = "RequestCancelledError";
  }
}

/**
 * Runs `work` with a signal that aborts at the deadline or when `cancel` does,
 * and settles as soon as either happens.
 *
 * The signal is what stops a real `fetch`, body read included. Settling on abort
 * independently of `work` is the guarantee that matters: an implementation that
 * ignores the signal (a stub, a polyfill, a library with its own transport)
 * still cannot hold the caller past the deadline. Whatever `work` does after
 * that is discarded.
 */
export function runWithDeadline<T>(
  work: (signal: AbortSignal) => Promise<T>,
  options: { deadlineMs?: number; cancel?: AbortSignal } = {},
): Promise<T> {
  const deadlineMs = options.deadlineMs ?? SYNC_REQUEST_DEADLINE_MS;
  const { cancel } = options;

  if (cancel?.aborted) return Promise.reject(new RequestCancelledError());

  const controller = new AbortController();

  return new Promise<T>((resolve, reject) => {
    const settle = (finish: () => void) => {
      clearTimeout(timer);
      cancel?.removeEventListener("abort", onCancel);
      finish();
    };

    const fail = (error: Error) => {
      settle(() => {
        controller.abort(error);
        reject(error);
      });
    };

    const onCancel = () => fail(new RequestCancelledError());
    const timer = setTimeout(
      () => fail(new RequestDeadlineError(deadlineMs)),
      deadlineMs,
    );
    cancel?.addEventListener("abort", onCancel, { once: true });

    let attempt: Promise<T>;
    try {
      attempt = work(controller.signal);
    } catch (error) {
      settle(() => reject(error));
      return;
    }

    attempt.then(
      (value) => settle(() => resolve(value)),
      // After an abort the rejection is the fetch's own AbortError; the promise
      // has already settled with the reason that matters, so this is a no-op.
      (error: unknown) => settle(() => reject(error)),
    );
  });
}
