import { describe, expect, it, vi } from "vitest";

import { REST_CYCLE_SUMMARY } from "@/domain/planning/template-first-cycle";
// The module opens a database client on import; reading a digest never uses it.
vi.mock("@/server/db/client", () => ({ db: {} }));

import { readDraftDigest } from "@/server/repositories/plan-drafts";

describe("readDraftDigest", () => {
  it("reads a summary stored with the em-dash wording as the current one", () => {
    const digest = readDraftDigest({
      summary: "A cycle of rest — nothing could be scheduled from the answers given.",
      warnings: [],
    });

    expect(digest?.summary).toBe(REST_CYCLE_SUMMARY);
  });

  it("leaves any other stored summary as it is", () => {
    const digest = readDraftDigest({
      summary: "Your first cycle of full-body training, three sessions a week.",
      warnings: ["Check the load."],
    });

    expect(digest).toMatchObject({
      summary: "Your first cycle of full-body training, three sessions a week.",
      warnings: ["Check the load."],
    });
  });
});
