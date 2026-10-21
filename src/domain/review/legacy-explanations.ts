/**
 * The review's sentences as they were worded before the em dashes came out.
 *
 * A review stores each action's explanation as the finished sentence, and its
 * blocking reasons the same way, so a review computed earlier still carries the
 * old text. The sentence names the exercise and the set count, so it cannot be
 * matched whole; the part that changed is the closing clause, which is fixed.
 * Each pair is that clause as it was and as it is now. The old text is only
 * read, by `currentExplanation`, and never written again.
 */
const LEGACY_CLAUSES: readonly (readonly [legacy: string, current: string])[] = [
  [
    ", so more sets are no longer the way forward — added load or a harder movement is.",
    ", so more sets are no longer the way forward. Added load or a harder movement is.",
  ],
  [
    ", so it stays put — variety comes from the accessories around it.",
    ", so it stays put. Variety comes from the accessories around it.",
  ],
];

/** The stored sentence as `explain` words it today; anything else comes back as it is. */
export function currentExplanation(text: string): string {
  let current = text;
  for (const [legacy, replacement] of LEGACY_CLAUSES) {
    if (current.endsWith(legacy)) {
      current = `${current.slice(0, -legacy.length)}${replacement}`;
    }
  }
  return current;
}

/**
 * The stored blocking reasons with each explanation read as it is worded today.
 * The column is `jsonb` the view types as unknown, so anything that is not a
 * list of reasons with a text explanation is passed through for the contract to
 * judge.
 */
export function currentBlockingReasons(stored: unknown): unknown {
  if (!Array.isArray(stored)) return stored;
  return stored.map((reason: unknown) => {
    if (typeof reason !== "object" || reason === null) return reason;
    const { explanation } = reason as { explanation?: unknown };
    return typeof explanation === "string"
      ? { ...reason, explanation: currentExplanation(explanation) }
      : reason;
  });
}
