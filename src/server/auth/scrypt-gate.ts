/**
 * A global ceiling on password hashing that is running or waiting at once.
 *
 * Every hash holds roughly 128 MiB while it runs, and the sign-in route runs
 * one even for a name nobody holds, so the per-address limiter alone leaves the
 * process's memory in the hands of whoever can rotate addresses. This bounds it
 * for the whole instance: a couple of hashes at a time, a short line behind
 * them, and a refusal the route turns into a fast 429 once the line is full.
 *
 * Deliberately free of `server-only` and of `@/server/env`, like
 * `password-hash.ts`, which it serves and which the recovery script loads under
 * plain Node.
 */

/** Hashes allowed to run at the same moment. */
export const SCRYPT_CONCURRENCY = 2;

/** Callers allowed to wait for a slot; the next one is refused. */
export const SCRYPT_MAX_WAITING = 6;

/** The line is full: the caller should answer 429 rather than queue. */
export class ScryptBusyError extends Error {
  constructor() {
    super("Password hashing is busy.");
    this.name = "ScryptBusyError";
  }
}

export type ScryptGate = {
  /** Runs `task` once a slot is free, or throws `ScryptBusyError` at once. */
  run<T>(task: () => Promise<T>): Promise<T>;
};

export function createScryptGate(
  concurrency: number = SCRYPT_CONCURRENCY,
  maxWaiting: number = SCRYPT_MAX_WAITING,
): ScryptGate {
  let running = 0;
  const waiting: Array<() => void> = [];

  function release(): void {
    const next = waiting.shift();
    // The slot passes straight to the next waiter, so `running` is unchanged.
    if (next) next();
    else running -= 1;
  }

  return {
    async run<T>(task: () => Promise<T>): Promise<T> {
      if (running >= concurrency) {
        if (waiting.length >= maxWaiting) throw new ScryptBusyError();
        await new Promise<void>((resolve) => waiting.push(resolve));
      } else {
        running += 1;
      }

      try {
        return await task();
      } finally {
        release();
      }
    },
  };
}

/** The one gate every hash in this process goes through. */
export const scryptGate: ScryptGate = createScryptGate();
