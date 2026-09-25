import { describe, expect, it } from "vitest";

import {
  createMismatchReloadGuard,
  MISMATCH_RELOAD_KEY,
  MISMATCH_RELOAD_TTL_MS,
} from "@/lib/auth/mismatch-reload-guard";

/**
 * The per-tab memory that keeps a stuck companion cookie from reloading a tab
 * forever, while a genuine account change still gets its one reload.
 */

function memoryStorage(): Storage {
  const items = new Map<string, string>();
  return {
    get length() {
      return items.size;
    },
    clear: () => items.clear(),
    getItem: (key) => items.get(key) ?? null,
    key: (index) => [...items.keys()][index] ?? null,
    removeItem: (key) => void items.delete(key),
    setItem: (key, value) => void items.set(key, value),
  };
}

describe("mismatch reload guard", () => {
  it("allows the first reload for a pair and refuses the repeat", () => {
    const storage = memoryStorage();
    const claim = createMismatchReloadGuard(
      () => storage,
      () => 5_000,
    );

    expect(claim("user-a", "user-b")).toBe(true);
    expect(claim("user-a", "user-b")).toBe(false);
  });

  it("treats a different cookie or answer as a new mismatch", () => {
    const storage = memoryStorage();
    const claim = createMismatchReloadGuard(
      () => storage,
      () => 5_000,
    );

    expect(claim("user-a", "user-b")).toBe(true);
    expect(claim("user-a", null)).toBe(true);
    expect(claim("user-c", null)).toBe(true);
  });

  it("forgets a pair after a short while, and each repeat renews it", () => {
    const storage = memoryStorage();
    let clock = 0;
    const claim = createMismatchReloadGuard(
      () => storage,
      () => clock,
    );

    expect(claim("user-a", "user-b")).toBe(true);
    clock += MISMATCH_RELOAD_TTL_MS - 1;
    expect(claim("user-a", "user-b")).toBe(false);
    clock += MISMATCH_RELOAD_TTL_MS - 1;
    expect(claim("user-a", "user-b")).toBe(false);
    clock += MISMATCH_RELOAD_TTL_MS;
    expect(claim("user-a", "user-b")).toBe(true);
  });

  it("ignores a stored value it did not write", () => {
    const storage = memoryStorage();
    storage.setItem(MISMATCH_RELOAD_KEY, "{not json");
    const claim = createMismatchReloadGuard(
      () => storage,
      () => 1,
    );

    expect(claim("user-a", "user-b")).toBe(true);
  });

  it("never reloads when the tab cannot remember", () => {
    const refusing = memoryStorage();
    refusing.setItem = () => {
      throw new DOMException("quota", "QuotaExceededError");
    };
    const unavailable = createMismatchReloadGuard(() => {
      throw new DOMException("denied", "SecurityError");
    });

    // A reload it could not record would repeat for as long as the cookie
    // stays stuck, so it declines rather than loop.
    expect(createMismatchReloadGuard(() => refusing)("user-a", "user-b")).toBe(false);
    expect(unavailable("user-a", "user-b")).toBe(false);
    expect(createMismatchReloadGuard(() => null)("user-a", "user-b")).toBe(false);
  });
});
