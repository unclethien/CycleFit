import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { useStartToday } from "@/features/today/use-start-today";
import type { SnapshotTodayPlanPayload } from "@/lib/workouts/snapshot";

/**
 * Starting a workout needs this browser's own database. When it has none, the
 * message has to say that, because "offline" sends the user to check a
 * connection that has nothing to do with it.
 */

const router = { push: vi.fn() };

vi.mock("next/navigation", () => ({ useRouter: () => router }));

vi.mock("@/features/offline/sync-engine-provider", () => ({
  useSyncEngine: () => ({ engine: null, db: null, state: {}, queueOwnerId: null }),
}));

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
});
