import { describe, expect, it } from "vitest";

import {
  createScryptGate,
  SCRYPT_CONCURRENCY,
  SCRYPT_MAX_WAITING,
  ScryptBusyError,
} from "@/server/auth/scrypt-gate";

/**
 * The ceiling on password hashing in flight. Each hash holds ~128 MiB, so the
 * gate has to bound running AND waiting, and refuse fast instead of queueing
 * without limit.
 */

function deferred() {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const tick = () => new Promise<void>((done) => setTimeout(done, 0));

describe("scrypt gate", () => {
  it("runs no more than the concurrency at once", async () => {
    const gate = createScryptGate(2, 10);
    let running = 0;
    let peak = 0;
    const release = deferred();

    const jobs = Array.from({ length: 6 }, () =>
      gate.run(async () => {
        running += 1;
        peak = Math.max(peak, running);
        await release.promise;
        running -= 1;
      }),
    );

    await tick();
    expect(running).toBe(2);

    release.resolve();
    await Promise.all(jobs);
    expect(peak).toBe(2);
  });

  it("refuses at once when the line is full", async () => {
    const gate = createScryptGate(1, 2);
    const release = deferred();
    const hold = () => gate.run(() => release.promise);

    const accepted = [hold(), hold(), hold()];
    await tick();

    await expect(hold()).rejects.toBeInstanceOf(ScryptBusyError);

    release.resolve();
    await Promise.all(accepted);
  });

  it("serves a caller again once the line has drained", async () => {
    const gate = createScryptGate(1, 0);
    const release = deferred();
    const first = gate.run(() => release.promise);

    await expect(gate.run(() => Promise.resolve())).rejects.toBeInstanceOf(
      ScryptBusyError,
    );

    release.resolve();
    await first;

    await expect(gate.run(() => Promise.resolve("done"))).resolves.toBe("done");
  });

  it("gives a slot back when a task throws", async () => {
    const gate = createScryptGate(1, 0);

    await expect(
      gate.run(() => Promise.reject(new Error("hash failed"))),
    ).rejects.toThrow("hash failed");

    await expect(gate.run(() => Promise.resolve("ok"))).resolves.toBe("ok");
  });

  it("hands the slot to waiters in order", async () => {
    const gate = createScryptGate(1, 5);
    const order: number[] = [];
    const release = deferred();

    const jobs = [0, 1, 2].map((index) =>
      gate.run(async () => {
        if (index === 0) await release.promise;
        order.push(index);
      }),
    );

    await tick();
    release.resolve();
    await Promise.all(jobs);

    expect(order).toEqual([0, 1, 2]);
  });

  it("ships a limit that suits one household", () => {
    expect(SCRYPT_CONCURRENCY).toBeGreaterThanOrEqual(1);
    expect(SCRYPT_MAX_WAITING).toBeGreaterThan(SCRYPT_CONCURRENCY);
  });
});
