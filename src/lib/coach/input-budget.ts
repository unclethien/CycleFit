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
 * 73.5 kB of counted bytes, roughly 18.4k real tokens — small for every model
 * the gateway routes to. It was 72 kB until the coach's topic rule (about half
 * a kilobyte of system prompt) left the varied dense plan below no room; the
 * half-kilobyte raise pays for that rule, not for offer fan-out.
 *
 * It is not a promise that every legal plan fits, and it was once written here
 * as one. What grows fastest is not the plan but what the server offers on it:
 * an active fortnight is around sixty planned rows, each with its target
 * options and up to six substitutes, so ninety option ids, three hundred and
 * sixty candidate ids and the sentences describing them cost more than the
 * days themselves. None of those are small — an option id is a 64-character
 * digest binding the whole bundle, and the engine's reason for having no next
 * target is a hundred-byte sentence. Written out per offer that was about
 * 64 kB of this budget on its own, and an ordinary turn was refused before the
 * model was called.
 *
 * `coach-v1.ts` states the semantics once and points repeated candidate lists,
 * names and server-written sentences at shared entries instead. Measured
 * against offers built by the real `editPermissionsFor`, a fortnight of sixty
 * rows and three hundred and sixty candidates is 54,315 bytes where the slots
 * repeat week to week, and 70,015 where the exercise and its weight change
 * every week — the varied shape did not fit at all until the sentences were
 * factored out. Both leave less room for the conversation than the plan does,
 * so a long one is trimmed from the oldest end.
 *
 * What the coach is sent is also narrowed before it is measured: the plan block
 * is today and the days left, and edit offers reach a week ahead
 * (`./plan-window`). On the first day of a second cycle written the way a
 * personal trainer writes one — twelve training days of seven lifts and a
 * cardio row, a full look-back behind every exercise — that is 63 kB counted
 * against the 75.7 kB the whole plan and every offer came to, which was refused.
 * The rate was checked against the real fast role: that turn's 57 kB request was
 * billed as 18.7k prompt tokens, 3.05 bytes per token, and the whole-plan
 * shape's 70 kB as 24.7k, 2.82 — id-heavy JSON tokenizes worst. Three bytes per
 * token is right to within a few percent, which the fast role's window absorbs
 * many times over, so the budget was not raised.
 *
 * A plan whose every row is a different exercise still will not fit — 90,557
 * bytes, with nothing left to factor — and `fitHistoryToBudget` refuses it
 * rather than sending a truncated one: a coach reasoning from half a plan is
 * worse than one that says it cannot answer this turn.
 */

export const COACH_INPUT_TOKEN_BUDGET = 24_500;
export const COACH_BYTES_PER_TOKEN = 3;
export const COACH_INPUT_BYTE_BUDGET = COACH_INPUT_TOKEN_BUDGET * COACH_BYTES_PER_TOKEN;

/**
 * The byte budget for a deployment: the documented one, or an operator's token
 * figure (`COACH_INPUT_TOKEN_BUDGET`) at the same conservative rate. The
 * environment is read by the server and handed in, so this module stays
 * browser-safe.
 */
export function coachInputByteBudget(tokenBudget: number | undefined): number {
  return tokenBudget === undefined
    ? COACH_INPUT_BYTE_BUDGET
    : tokenBudget * COACH_BYTES_PER_TOKEN;
}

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
