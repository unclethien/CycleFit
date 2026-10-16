import { describe, expect, it } from "vitest";

import {
  COACH_BYTES_PER_TOKEN,
  COACH_INPUT_BYTE_BUDGET,
  COACH_INPUT_TOKEN_BUDGET,
  COACH_MAX_HISTORY_TURNS,
  coachInputByteBudget,
  fitHistoryToBudget,
  serializedBytes,
} from "@/lib/coach/input-budget";

/**
 * The budget is what keeps a long conversation from becoming a request the
 * model cannot take. It trims from the oldest end, says so, and refuses rather
 * than sends when the required context alone is too large.
 */

const turn = (index: number, size = 10) => ({
  role: index % 2 === 0 ? ("user" as const) : ("assistant" as const),
  text: `${String(index)}:${"x".repeat(size)}`,
});

/** A measure that charges a fixed overhead plus the turns' own bytes. */
const measure =
  (overhead: number) =>
  (history: { text: string }[]): number =>
    overhead + history.reduce((sum, item) => sum + item.text.length, 0);

describe("fitHistoryToBudget", () => {
  it("keeps everything when it fits", () => {
    const history = [turn(0), turn(1), turn(2)];
    const fitted = fitHistoryToBudget(history, measure(100), 1_000);

    expect(fitted).toMatchObject({ ok: true, trimmed: false });
    if (fitted.ok) expect(fitted.history).toEqual(history);
  });

  it("shows at most the most recent twelve turns, and says older ones were left out", () => {
    const history = Array.from({ length: 20 }, (_unused, index) => turn(index));
    const fitted = fitHistoryToBudget(history, measure(0), 100_000);

    expect(fitted.ok).toBe(true);
    if (!fitted.ok) return;
    expect(fitted.history).toHaveLength(COACH_MAX_HISTORY_TURNS);
    expect(fitted.history[0]).toEqual(turn(20 - COACH_MAX_HISTORY_TURNS));
    expect(fitted.trimmed).toBe(true);
  });

  it("drops the oldest turns first until the whole prompt fits", () => {
    const history = [turn(0, 50), turn(1, 50), turn(2, 50), turn(3, 50)];
    // Overhead plus two turns fits; three does not.
    const fitted = fitHistoryToBudget(history, measure(100), 100 + 2 * 52);

    expect(fitted.ok).toBe(true);
    if (!fitted.ok) return;
    expect(fitted.history).toEqual([turn(2, 50), turn(3, 50)]);
    expect(fitted.trimmed).toBe(true);
    expect(fitted.bytes).toBeLessThanOrEqual(100 + 2 * 52);
  });

  it("refuses when the required context does not fit even with no history", () => {
    const fitted = fitHistoryToBudget([turn(0)], measure(5_000), 1_000);

    expect(fitted).toEqual({ ok: false, reason: "context_too_large", bytes: 5_000 });
  });

  it("keeps the documented conservative rate, not a chars-over-four guess", () => {
    expect(COACH_BYTES_PER_TOKEN).toBe(3);
    expect(COACH_INPUT_TOKEN_BUDGET).toBe(
      Math.floor(COACH_INPUT_BYTE_BUDGET / COACH_BYTES_PER_TOKEN),
    );
    expect(COACH_INPUT_BYTE_BUDGET).toBe(128 * 1024);
    expect(COACH_INPUT_TOKEN_BUDGET).toBe(43_690);
  });
});

describe("coachInputByteBudget", () => {
  it("is the documented budget when nothing overrides it", () => {
    expect(coachInputByteBudget(undefined)).toBe(COACH_INPUT_BYTE_BUDGET);
  });

  it("converts an operator's token budget at the same conservative rate", () => {
    expect(coachInputByteBudget(30_000)).toBe(30_000 * COACH_BYTES_PER_TOKEN);
  });
});

describe("serializedBytes", () => {
  it("counts UTF-8 bytes of the JSON form, so non-Latin text is not undercounted", () => {
    expect(serializedBytes("abc")).toBe(5);
    expect(serializedBytes("日本")).toBe(8);
  });
});
