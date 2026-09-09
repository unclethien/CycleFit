import { describe, expect, it } from "vitest";

import {
  refreshCandidateIds,
  refreshGateOffers,
  refreshOffersOf,
  type RefreshActionRow,
} from "@/domain/review/refresh-offer";

/**
 * Which stored decisions count as "the review offered a swap".
 *
 * Four readers ask this question — the deterministic draft, the prompt, the
 * gates and the activation re-check — and they must all get the same answer,
 * days apart, from the same stored rows. So the interesting cases are the ones
 * where a row exists but is not an offer: a blocked classification, a proposal
 * that no longer parses, an empty ranking, another kind of action entirely.
 * Reading any of those as an offer would let a plan enact a decision the review
 * withheld.
 */

const ROW = "11111111-1111-4111-8111-111111111111";
const CHEST_SUPPORTED_ROW = "22222222-2222-4222-8222-222222222222";
const CABLE_ROW = "33333333-3333-4333-8333-333333333333";
const CURL = "44444444-4444-4444-8444-444444444444";
const HAMMER_CURL = "55555555-5555-4555-8555-555555555555";

function candidate(overrides: Record<string, unknown> = {}) {
  return {
    exerciseId: CHEST_SUPPORTED_ROW,
    name: "Chest-Supported Row",
    sets: 3,
    repMin: 8,
    repMax: 12,
    source: "catalog",
    why: "refresh_due_tenure",
    ...overrides,
  };
}

function action(overrides: Partial<RefreshActionRow> = {}): RefreshActionRow {
  return {
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
    action: "refresh_exercise",
    exerciseId: ROW,
    blocked: false,
    proposed: { candidates: [candidate()] },
    explanation: "The Barbell Row has been in your plan for 3 cycles.",
    ...overrides,
  };
}

describe("the refresh offers of a review", () => {
  it("reads the ranked list, the exercise it replaces and the review's words", () => {
    expect(refreshOffersOf([action()])).toEqual([
      {
        actionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
        exerciseId: ROW,
        why: "The Barbell Row has been in your plan for 3 cycles.",
        candidates: [candidate()],
      },
    ]);
  });

  it("keeps the review's ranking rather than reordering it", () => {
    const [offer] = refreshOffersOf([
      action({
        proposed: {
          candidates: [
            candidate({ exerciseId: CABLE_ROW, name: "Cable Row" }),
            candidate(),
          ],
        },
      }),
    ]);

    expect(offer?.candidates.map((entry) => entry.exerciseId)).toEqual([
      CABLE_ROW,
      CHEST_SUPPORTED_ROW,
    ]);
  });

  it("offers nothing for a decision the review blocked", () => {
    // A blocked refresh is the review explaining why it is not swapping
    // anything; enacting it anyway would honour a decision it withheld.
    expect(refreshOffersOf([action({ blocked: true })])).toEqual([]);
  });

  it("offers nothing when the ranking came back empty", () => {
    expect(refreshOffersOf([action({ proposed: { candidates: [] } })])).toEqual([]);
  });

  it("offers nothing for a proposal it cannot read back", () => {
    for (const proposed of [
      null,
      {},
      { candidates: [candidate({ source: "somewhere-else" })] },
      { candidates: [candidate({ sets: 0 })] },
      { candidates: [candidate({ why: "made_it_up" })] },
      { candidates: [candidate({ exerciseId: "not-a-uuid" })] },
      // The targets a refresh states, and only those: a load would mean the
      // replacement inherited a weight it has no history for.
      { candidates: [{ ...candidate(), targetLoadKg: "40" }] },
    ]) {
      expect(refreshOffersOf([action({ proposed })])).toEqual([]);
    }
  });

  it("offers nothing for a row that names no exercise to replace", () => {
    expect(refreshOffersOf([action({ exerciseId: null })])).toEqual([]);
  });

  it("ignores every other kind of decision the review made", () => {
    expect(
      refreshOffersOf([
        action({ action: "increase_weight" }),
        action({ action: "introduce_inspiration_exercise" }),
      ]),
    ).toEqual([]);
  });

  it("reports an empty reason when the row carried no sentence", () => {
    const [offer] = refreshOffersOf([action({ explanation: undefined })]);

    expect(offer?.why).toBe("");
  });

  it("hands the gates each offer's candidates by id", () => {
    const [gated] = refreshGateOffers(refreshOffersOf([action()]));

    expect(gated?.exerciseId).toBe(ROW);
    expect(gated?.candidates.get(CHEST_SUPPORTED_ROW)).toEqual({
      sets: 3,
      repMin: 8,
      repMax: 12,
    });
    // Only the targets: the gate compares numbers, and a name or a source in
    // there would be a value nothing checks.
    expect([...(gated?.candidates.keys() ?? [])]).toEqual([CHEST_SUPPORTED_ROW]);
  });

  it("names every candidate once for the pool the gates check against", () => {
    const ids = refreshCandidateIds(
      refreshOffersOf([
        action({
          proposed: {
            candidates: [candidate(), candidate({ exerciseId: CABLE_ROW })],
          },
        }),
        action({
          id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
          exerciseId: CURL,
          proposed: {
            candidates: [
              candidate({ exerciseId: HAMMER_CURL, name: "Hammer Curl" }),
              // The same replacement can be ranked for two exercises; the pool
              // is a set of ids, not a list per offer.
              candidate({ exerciseId: CABLE_ROW }),
            ],
          },
        }),
      ]),
    );

    expect(ids).toEqual([CHEST_SUPPORTED_ROW, CABLE_ROW, HAMMER_CURL]);
  });
});
