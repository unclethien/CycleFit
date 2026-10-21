import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  PLAN_REFRESH_TIMEOUT_MS,
  usePlanRefresh,
} from "@/features/today/use-plan-refresh";

/**
 * Asking for today's plan without waiting to be told.
 *
 * A screen that already knows its plan is out of date (another day's, or cached
 * before the server said whether the day was done) should fetch the current
 * one itself the moment the server can be reached, once, and leave the manual
 * refresh for everything after that.
 */

const world = vi.hoisted(() => ({
  reachable: true,
  db: {} as object | null,
  refresh: vi.fn(),
}));

vi.mock("@/features/offline/sync-engine-provider", () => ({
  useSyncEngine: () => ({
    db: world.db,
    queueOwnerId: "owner",
    state: { reachable: world.reachable },
  }),
}));

vi.mock("@/features/workouts/use-workout-snapshot", () => ({
  refreshWorkoutSnapshot: (...args: unknown[]) => world.refresh(...args) as unknown,
}));

beforeEach(() => {
  world.reachable = true;
  world.db = {};
  world.refresh.mockReset();
  world.refresh.mockResolvedValue({ status: "committed" });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("usePlanRefresh with auto", () => {
  it("asks once on its own when the server can be reached", async () => {
    const { result } = renderHook(() => usePlanRefresh({ auto: true }));

    await waitFor(() => expect(world.refresh).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(result.current.refreshing).toBe(false));
    expect(result.current.failed).toBe(false);
  });

  it("does not ask without being told to", async () => {
    renderHook(() => usePlanRefresh());
    renderHook(() => usePlanRefresh({ auto: false }));

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(world.refresh).not.toHaveBeenCalled();
  });

  it("waits for the server to be reachable instead of failing offline", async () => {
    world.reachable = false;
    const { rerender, result } = renderHook(() => usePlanRefresh({ auto: true }));

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(world.refresh).not.toHaveBeenCalled();
    expect(result.current.failed).toBe(false);

    world.reachable = true;
    rerender();

    await waitFor(() => expect(world.refresh).toHaveBeenCalledTimes(1));
  });

  it("does not ask again on later renders, only when asked for again", async () => {
    const props = { auto: true };
    const { rerender } = renderHook((p: { auto: boolean }) => usePlanRefresh(p), {
      initialProps: props,
    });
    await waitFor(() => expect(world.refresh).toHaveBeenCalledTimes(1));

    rerender({ auto: true });
    rerender({ auto: true });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(world.refresh).toHaveBeenCalledTimes(1);

    // The screen caught up and, later, fell behind again.
    rerender({ auto: false });
    rerender({ auto: true });
    await waitFor(() => expect(world.refresh).toHaveBeenCalledTimes(2));
  });

  it("does not loop on a server that answers badly, and says it failed", async () => {
    world.refresh.mockRejectedValue(new Error("boom"));
    const { result } = renderHook(() => usePlanRefresh({ auto: true }));

    await waitFor(() => expect(result.current.failed).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(world.refresh).toHaveBeenCalledTimes(1);
  });

  it("reads an answer this build cannot parse as a failure", async () => {
    world.refresh.mockResolvedValue({ status: "invalid" });
    const { result } = renderHook(() => usePlanRefresh({ auto: true }));

    await waitFor(() => expect(result.current.failed).toBe(true));
  });

  it("stops waiting on a request that never answers", async () => {
    vi.useFakeTimers();
    world.refresh.mockReturnValue(new Promise(() => {}));
    const { result } = renderHook(() => usePlanRefresh({ auto: true }));
    expect(result.current.refreshing).toBe(true);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(PLAN_REFRESH_TIMEOUT_MS + 1);
    });

    expect(result.current.refreshing).toBe(false);
    expect(result.current.failed).toBe(true);
  });

  it("does nothing while the device has no database to refresh into", async () => {
    world.db = null;
    renderHook(() => usePlanRefresh({ auto: true }));

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(world.refresh).not.toHaveBeenCalled();
  });

  it("still refreshes by hand, and a later success clears the failure", async () => {
    world.refresh.mockRejectedValueOnce(new Error("boom"));
    const { result } = renderHook(() => usePlanRefresh());

    await act(() => result.current.refresh());
    expect(result.current.failed).toBe(true);

    await act(() => result.current.refresh());
    expect(result.current.failed).toBe(false);
    expect(world.refresh).toHaveBeenCalledTimes(2);
  });
});

describe("usePlanRefresh after the screen is gone", () => {
  it("does not touch state when a request lands after unmount", async () => {
    let answer: (value: { status: string }) => void = () => {};
    world.refresh.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const { result, unmount } = renderHook(() => usePlanRefresh());

    let pending: Promise<void> = Promise.resolve();
    act(() => {
      pending = result.current.refresh();
    });
    unmount();

    // React reads window.event to schedule any state update, even one for an
    // unmounted hook. Make that read fail the way a torn-down test window does.
    Object.defineProperty(window, "event", {
      configurable: true,
      get() {
        throw new ReferenceError("window is not defined");
      },
    });
    try {
      answer({ status: "committed" });
      await expect(pending).resolves.toBeUndefined();
    } finally {
      Reflect.deleteProperty(window, "event");
    }
  });
});

describe("usePlanRefresh confirmed", () => {
  it("is the server's word once a refresh commits, and not before", async () => {
    const { result } = renderHook(() => usePlanRefresh({ zone: "America/Chicago" }));
    expect(result.current.confirmed).toBe(false);

    await act(() => result.current.refresh());
    expect(result.current.confirmed).toBe(true);
  });

  it("is not given by a refresh that failed, timed out or answered badly", async () => {
    world.refresh.mockRejectedValueOnce(new Error("boom"));
    world.refresh.mockResolvedValueOnce({ status: "invalid" });
    world.refresh.mockResolvedValueOnce({ status: "superseded", reason: "overtaken" });
    const { result } = renderHook(() => usePlanRefresh({ zone: "America/Chicago" }));

    await act(() => result.current.refresh());
    expect(result.current.confirmed).toBe(false);
    await act(() => result.current.refresh());
    expect(result.current.confirmed).toBe(false);
    await act(() => result.current.refresh());
    expect(result.current.confirmed).toBe(false);
  });

  it("lapses at the next midnight, when the plan really is a day old", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-08-29T20:00:00Z"));
    const { result, rerender } = renderHook(() =>
      usePlanRefresh({ zone: "America/Chicago" }),
    );
    await act(() => result.current.refresh());
    expect(result.current.confirmed).toBe(true);

    // 21:00 in Chicago the same day, then past its midnight.
    vi.setSystemTime(new Date("2026-08-30T02:00:00Z"));
    rerender();
    expect(result.current.confirmed).toBe(true);
    vi.setSystemTime(new Date("2026-08-30T06:00:00Z"));
    rerender();
    expect(result.current.confirmed).toBe(false);
  });
});
