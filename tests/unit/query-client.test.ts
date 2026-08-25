import { describe, expect, it } from "vitest";

import { getQueryClient } from "@/lib/query/client";

/**
 * The defaults encode a device profile, not a preference: a phone flapping
 * between signal and none in a gym. Each of these had, or would have, a comment
 * saying one thing while the value said another — which is worse than either,
 * because the comment is what the next reader trusts.
 */

describe("query client defaults", () => {
  it("does not refetch on reconnect", () => {
    // A reconnect blip on a gym phone would stampede every mounted query at
    // once. The Phase 3 sync engine drives reconciliation instead.
    const queries = getQueryClient().getDefaultOptions().queries;

    expect(queries?.refetchOnReconnect).toBe(false);
  });

  it("still refetches on window focus, which is a deliberate user action", () => {
    // Pinned so the fix above cannot be over-applied into "never refetch".
    const queries = getQueryClient().getDefaultOptions().queries;

    expect(queries?.refetchOnWindowFocus).toBe(true);
  });

  it("never retries mutations, because the op queue owns that", () => {
    const mutations = getQueryClient().getDefaultOptions().mutations;

    expect(mutations?.retry).toBe(false);
  });
});
