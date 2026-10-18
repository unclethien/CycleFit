import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useProfileNow } from "@/features/today/use-profile-day";
import { profileToday } from "@/lib/dates/profile-today";

/**
 * A screen left open across the profile's midnight must notice the day change.
 * The clock is faked so the boundary can be crossed without waiting for it.
 */

const ZONE = "America/Chicago";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("useProfileNow", () => {
  it("moves to the next day just after the profile's midnight, and keeps going", () => {
    // 23:59:30 in Chicago on the 25th.
    vi.setSystemTime(new Date("2026-08-26T04:59:30Z"));
    const { result } = renderHook(() => useProfileNow(ZONE));
    expect(profileToday(ZONE, result.current)).toBe("2026-08-25");

    act(() => {
      vi.advanceTimersByTime(31_000);
    });
    expect(profileToday(ZONE, result.current)).toBe("2026-08-26");

    // Re-armed for the following midnight, not a one-shot.
    act(() => {
      vi.advanceTimersByTime(24 * 3_600_000);
    });
    expect(profileToday(ZONE, result.current)).toBe("2026-08-27");
  });

  it("re-reads the clock when the page comes back to the foreground", () => {
    vi.setSystemTime(new Date("2026-08-25T18:00:00Z"));
    const { result } = renderHook(() => useProfileNow(ZONE));
    const first = result.current;

    // A backgrounded page's timers are not promised to run on time.
    vi.setSystemTime(new Date("2026-08-26T18:00:00Z"));
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });

    expect(result.current.getTime()).toBeGreaterThan(first.getTime());
    expect(profileToday(ZONE, result.current)).toBe("2026-08-26");
  });

  it("schedules nothing without a usable zone", () => {
    vi.setSystemTime(new Date("2026-08-25T18:00:00Z"));
    renderHook(() => useProfileNow(null));
    renderHook(() => useProfileNow("Not/AZone"));

    expect(vi.getTimerCount()).toBe(0);
  });

  it("ticks on the interval it is given, so an elapsed time keeps moving", () => {
    vi.setSystemTime(new Date("2026-08-25T18:00:00Z"));
    const { result } = renderHook(() => useProfileNow(ZONE, { everyMs: 60_000 }));
    const first = result.current.getTime();

    act(() => {
      vi.advanceTimersByTime(3 * 60_000);
    });

    expect(result.current.getTime() - first).toBe(3 * 60_000);
  });

  it("does not tick unless asked to", () => {
    vi.setSystemTime(new Date("2026-08-25T18:00:00Z"));
    const { result } = renderHook(() => useProfileNow(ZONE));
    const first = result.current.getTime();

    act(() => {
      vi.advanceTimersByTime(10 * 60_000);
    });

    expect(result.current.getTime()).toBe(first);
  });

  it("re-reads the clock when the zone becomes known after the first render", () => {
    vi.setSystemTime(new Date("2026-08-25T18:00:00Z"));
    const { result, rerender } = renderHook(
      ({ zone }: { zone: string | null }) => useProfileNow(zone),
      { initialProps: { zone: null as string | null } },
    );
    const first = result.current.getTime();

    // The snapshot arrived late; the clock moved on while it was loading.
    vi.setSystemTime(new Date("2026-08-25T18:30:00Z"));
    rerender({ zone: ZONE });
    act(() => {
      vi.advanceTimersByTime(1);
    });

    expect(result.current.getTime()).toBeGreaterThan(first);
  });
});
