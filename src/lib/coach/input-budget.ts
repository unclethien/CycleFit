/**
 * How much of a conversation the coach is shown.
 *
 * The provider's tokenizer is not available to this process, so the budget is
 * kept in bytes of serialized input with a deliberately conservative rate:
 * three bytes per token is well under what English prose tokenizes at, and JSON
 * punctuation, ids and non-Latin text all tokenize worse than prose. A chars/4
 * guess would admit prompts the model cannot take. The budget counts the system
 * prompt, the response schema and the room a schema repair needs, not only the
 * turns.
 *
 * The token figure is sized for the plan, not the conversation: a full
 * fourteen-day cycle with a log behind every exercise is most of the prompt,
 * and the fixed parts (system rules, schema, repair reserve) are about ten
 * kilobytes before a single day is listed. At this rate the budget is
 * 72 kB of counted bytes, roughly 18k real tokens — small for every model the
 * gateway routes to, large enough that a real plan never trips it.
 */

export const COACH_INPUT_TOKEN_BUDGET = 24_000;
export const COACH_BYTES_PER_TOKEN = 3;
export const COACH_INPUT_BYTE_BUDGET = COACH_INPUT_TOKEN_BUDGET * COACH_BYTES_PER_TOKEN;

/** The most recent turns the coach may be shown, before the byte budget applies. */
export const COACH_MAX_HISTORY_TURNS = 12;

export type FittedHistory<T> =
  | { ok: true; history: T[]; trimmed: boolean; bytes: number }
  | { ok: false; reason: "context_too_large"; bytes: number };

/**
 * Drops the oldest turns until the whole prompt fits.
 *
 * `sizeOf` measures the complete serialized input for a candidate history — the
 * caller knows what surrounds the turns; this function only knows which turns
 * are oldest. When even an empty history does not fit, the required context
 * itself is too large and the turn is refused rather than sent truncated.
 */
export function fitHistoryToBudget<T>(
  history: readonly T[],
  sizeOf: (history: T[]) => number,
  budget = COACH_INPUT_BYTE_BUDGET,
): FittedHistory<T> {
  const recent = history.slice(-COACH_MAX_HISTORY_TURNS);
  let trimmed = recent.length < history.length;
  let candidate = recent;
  let bytes = sizeOf(candidate);

  while (bytes > budget && candidate.length > 0) {
    candidate = candidate.slice(1);
    trimmed = true;
    bytes = sizeOf(candidate);
  }

  if (bytes > budget) return { ok: false, reason: "context_too_large", bytes };
  return { ok: true, history: candidate, trimmed, bytes };
}

/** UTF-8 bytes of a value's JSON form, the unit the budget is kept in. */
export function serializedBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}
