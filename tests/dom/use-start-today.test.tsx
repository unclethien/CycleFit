import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useStartToday } from "@/features/today/use-start-today";
import type { SnapshotTodayPlanPayload } from "@/lib/workouts/snapshot";

/**
 * Starting a workout needs this browser's own database. When it has none, the
 * message has to say that, because "offline" sends the user to check a
 * connection that has nothing to do with it.
 */

const router = { push: vi.fn() };

vi.mock("next/navigation", () => ({ useRouter: () => router }));

const sync = vi.hoisted(() => ({
  value: {
    engine: null as null,
    db: null as object | null,
    state: {} as { reachable?: boolean; snapshotStale?: boolean },
    queueOwnerId: null as string | null,
  },
}));

vi.mock("@/features/offline/sync-engine-provider", () => ({
  useSyncEngine: () => sync.value,
}));

/** The request the plan refresh makes; the answer is the test's to give. */
const refreshAnswer = vi.hoisted(() => ({
  next: null as null | (() => Promise<{ status: string }>),
}));

vi.mock("@/features/workouts/use-workout-snapshot", () => ({
  refreshWorkoutSnapshot: () =>
    refreshAnswer.next === null ? new Promise<never>(() => {}) : refreshAnswer.next(),
}));

beforeEach(() => {
  router.push.mockClear();
  sync.value = { engine: null, db: null, state: {}, queueOwnerId: null };
  refreshAnswer.next = null;
});

describe("useStartToday", () => {
  it("blames the browser's missing storage, not the connection, and goes nowhere", async () => {
    const { result } = renderHook(() =>
      useStartToday({} as SnapshotTodayPlanPayload, []),
    );

    await act(async () => {
      await result.current.start();
    });

    expect(result.current.error).toMatch(
      /this browser cannot save workouts on this device/i,
    );
    expect(result.current.error).not.toMatch(/offline/i);
    expect(result.current.starting).toBe(false);
    expect(router.push).not.toHaveBeenCalled();
  });

  describe("after a delivered workout whose refresh did not land", () => {
    // The copy says "not done" for a day the server now holds as finished, so
    // Start must wait for the server's word the way it does for an unknown day.
    const reading = (): SnapshotTodayPlanPayload =>
      ({ completedToday: null }) as SnapshotTodayPlanPayload;

    function staleSnapshotDevice(): void {
      sync.value = {
        engine: null,
        db: {},
        state: { reachable: true, snapshotStale: true },
        queueOwnerId: "owner",
      };
    }

    it("gates Start and asks the server on its own", async () => {
      staleSnapshotDevice();
      const asked = vi.fn(() => new Promise<{ status: string }>(() => {}));
      refreshAnswer.next = asked;

      const { result } = renderHook(() => useStartToday(reading(), []));

      expect(result.current.gated).toBe(true);
      expect(result.current.checking).toBe(true);
      expect(result.current.gateMessage).toMatch(/checking today.s plan/i);
      await waitFor(() => expect(asked).toHaveBeenCalledTimes(1));

      await act(async () => {
        await result.current.start();
      });
      expect(result.current.error).toMatch(/checking today.s plan/i);
      expect(router.push).not.toHaveBeenCalled();
    });

    it("lets the saved plan through once the server could not be asked", async () => {
      staleSnapshotDevice();
      refreshAnswer.next = () => Promise.resolve({ status: "invalid" });

      const { result } = renderHook(() => useStartToday(reading(), []));

      await waitFor(() => expect(result.current.gated).toBe(false));
      expect(result.current.gateMessage).toBeNull();
    });

    it("does not gate a deliberate repeat, which already knows the day is done", () => {
      staleSnapshotDevice();

      const { result } = renderHook(() =>
        useStartToday(reading(), [], { repeat: true }),
      );

      expect(result.current.gated).toBe(false);
    });

    it("does not gate a copy that is current", () => {
      sync.value = {
        engine: null,
        db: {},
        state: { reachable: true, snapshotStale: false },
        queueOwnerId: "owner",
      };

      const { result } = renderHook(() => useStartToday(reading(), []));

      expect(result.current.gated).toBe(false);
    });
  });
});
