import { describe, expect, it, vi } from "vitest";

// The repository opens a database client on import; the read below is given its
// own runner.
vi.mock("@/server/db/client", () => ({ db: {} }));
vi.mock("@/server/env", () => ({ env: {} }));

import { findReviewActions } from "@/server/repositories/reviews";

type Runner = Parameters<typeof findReviewActions>[1];

/** A runner whose one query resolves to these rows, whatever it is asked. */
function runnerReturning(rows: unknown[]): Runner {
  const query = {
    from: () => query,
    where: () => query,
    orderBy: () => Promise.resolve(rows),
  };
  return { select: () => query } as unknown as Runner;
}

const stored = (overrides: Record<string, unknown>) => ({
  id: "00000000-0000-4000-8000-000000000001",
  action: "keep",
  scope: "exercise",
  exerciseId: null,
  workoutDayId: null,
  current: null,
  proposed: null,
  reasonCode: "compound_preserved",
  explanation: "",
  blocked: false,
  blockingReasons: [],
  ...overrides,
});

describe("findReviewActions", () => {
  it("reads explanations stored with the em-dash wording as the current ones", async () => {
    const actions = await findReviewActions(
      "review-id",
      runnerReturning([
        stored({
          explanation:
            "Back squat is a main lift, so it stays put — variety comes from the accessories around it.",
          blocked: true,
          blockingReasons: [
            {
              reasonCode: "bodyweight_max_sets",
              explanation:
                "Push-up is already at 5 sets, so more sets are no longer the way forward — added load or a harder movement is.",
            },
          ],
        }),
      ]),
    );

    expect(actions[0]?.explanation).toBe(
      "Back squat is a main lift, so it stays put. Variety comes from the accessories around it.",
    );
    expect(actions[0]?.blockingReasons).toEqual([
      {
        reasonCode: "bodyweight_max_sets",
        explanation:
          "Push-up is already at 5 sets, so more sets are no longer the way forward. Added load or a harder movement is.",
      },
    ]);
  });

  it("keeps every other column and sentence as stored", async () => {
    const row = stored({ explanation: "Nothing in this cycle calls for a change." });
    expect(await findReviewActions("review-id", runnerReturning([row]))).toEqual([row]);
  });
});
