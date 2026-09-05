import { describe, expect, it } from "vitest";

import { readStatsTab } from "@/features/stats/stats-tabs";

/**
 * The `?tab=` the Stats page opens on.
 *
 * It arrives from three places that do not agree with each other: the finish
 * flow, an old `/history` bookmark through the redirect, and whatever a person
 * types. None of them is allowed to 500 the route, so every reading that is not
 * one of the four falls back rather than throwing.
 */

describe("readStatsTab", () => {
  it("opens the segment that was asked for", () => {
    expect(readStatsTab("history")).toBe("history");
    expect(readStatsTab("body")).toBe("body");
  });

  it("opens the Overview when nothing was asked for", () => {
    expect(readStatsTab(undefined)).toBe("overview");
    expect(readStatsTab("")).toBe("overview");
  });

  it("opens the Overview rather than erroring on a segment that does not exist", () => {
    expect(readStatsTab("muscles")).toBe("overview");
  });

  it("takes the first of a repeated parameter", () => {
    // `?tab=body&tab=history` is a URL anyone can type, and Next hands it over
    // as an array.
    expect(readStatsTab(["body", "history"])).toBe("body");
    expect(readStatsTab([])).toBe("overview");
  });
});
