import { afterEach, describe, expect, it } from "vitest";

import { webLocksLiveness } from "@/lib/offline/sender-liveness";

/**
 * A runtime is alive for as long as it holds a Web Lock named for its owner id.
 * The browser's lock manager is replaced with a fake that records what was
 * requested, because jsdom has none.
 */

type Held = { name: string };

function installLocks(overrides: { query?: () => Promise<{ held?: Held[] }> } = {}): {
  held: Held[];
} {
  const held: Held[] = [];
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: {
      request: (name: string, callback: () => Promise<never>) => {
        held.push({ name });
        return callback();
      },
      query: overrides.query ?? (() => Promise.resolve({ held })),
    },
  });
  return { held };
}

afterEach(() => {
  Reflect.deleteProperty(navigator, "locks");
});

describe("sender liveness", () => {
  it("reads every other runtime as gone where there is no Web Locks API", async () => {
    await webLocksLiveness.announce("this-tab");

    expect(await webLocksLiveness.liveOwners()).toEqual(new Set());
  });

  it("holds a lock named for the owner and reports that owner alive", async () => {
    const { held } = installLocks();
    held.push({ name: "something-else-entirely" });

    await webLocksLiveness.announce("this-tab");

    expect(held.map((lock) => lock.name)).toContain("cyclefit-sender:this-tab");
    expect(await webLocksLiveness.liveOwners()).toEqual(new Set(["this-tab"]));
  });

  it("reads every runtime as gone when the lock manager cannot be asked", async () => {
    installLocks({ query: () => Promise.reject(new Error("refused")) });

    expect(await webLocksLiveness.liveOwners()).toEqual(new Set());
  });

  it("does not hang when the browser refuses the lock request", async () => {
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: {
        request: () => Promise.reject(new Error("refused")),
        query: () => Promise.resolve({ held: [] }),
      },
    });

    await expect(webLocksLiveness.announce("this-tab")).resolves.toBeUndefined();
  });
});
