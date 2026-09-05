import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { BodyMap } from "@/components/body-map";
import { levelsOf } from "@/domain/muscles/body-regions";

/**
 * The figure when its geometry never arrives.
 *
 * Its own file because the outcome under test is a failed dynamic import, and
 * the mock that produces one has to be in place before the component module is
 * ever evaluated. A chunk really does go missing — a page left open across a
 * deploy asks for a file that is no longer there — and the map is a reading,
 * not a control, so the only correct answer is to keep the placeholder and say
 * nothing.
 */

const attempts = vi.hoisted(() => ({ count: 0 }));

vi.mock("@/components/body-paths", () => {
  attempts.count += 1;
  if (attempts.count === 1) throw new Error("Loading chunk body-paths failed");
  return {
    default: { front: { vb: "0 0 10 10", p: {} }, back: { vb: "0 0 10 10", p: {} } },
  };
});

/** Long enough for Node to have reported an unhandled rejection if there was one. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("<BodyMap /> when the geometry cannot be fetched", () => {
  it("keeps the placeholder up rather than faulting the screen", async () => {
    const rejections: unknown[] = [];
    const record = (reason: unknown) => rejections.push(reason);
    process.on("unhandledRejection", record);

    try {
      render(<BodyMap levels={levelsOf({ chest: 4 })} />);
      await settle();

      expect(screen.getByTestId("body-map-loading")).toBeDefined();
      expect(screen.queryByLabelText("Front of the body")).toBeNull();
      // The reader can do nothing about a missing chunk, so the failure is
      // swallowed deliberately — but swallowed, not left dangling as a
      // rejection nobody handles.
      expect(rejections).toEqual([]);
    } finally {
      process.off("unhandledRejection", record);
    }
  });

  it("asks again on the next mount instead of staying broken for the session", async () => {
    // The first attempt is cached in a module-level promise so a second map
    // costs no second fetch. A rejection must not be cached that way, or one
    // transient miss leaves every map on the screen blank until a reload.
    render(<BodyMap levels={levelsOf({ chest: 4 })} />);

    expect(await screen.findByLabelText("Front of the body")).toBeDefined();
    expect(attempts.count).toBe(2);
  });
});
