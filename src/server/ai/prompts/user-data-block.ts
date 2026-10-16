import "server-only";

/**
 * The fence every prompt puts user-supplied text inside (docs/AI_SAFETY.md,
 * "Prompt injection").
 *
 * Shared rather than repeated per prompt so the fence and the stripping that
 * protects it cannot drift apart: a prompt that opened the block with this
 * marker but stripped a different one would fence nothing.
 */
export const BLOCK = { open: "<user-data", close: "</user-data>" } as const;

/**
 * Removes anything that could pass for the fence itself.
 *
 * Stripped rather than escaped: a user whose goal genuinely contains the marker
 * loses those characters, and a user trying to break out of the block loses the
 * attempt.
 *
 * The match is deliberately looser than the marker it protects. An exact
 * `split("</user-data>")` leaves `</user-data >`, `</USER-DATA>` and
 * `</user-data\n>` intact, and a language model reads all three as a closing
 * tag — the strictness of the check has to match the tolerance of the reader,
 * not the precision of the writer. Opening forms go too, so text inside the
 * block cannot imitate the structure at all.
 *
 * Repeated until the text stops changing: removing a marker can join the
 * characters either side of it into a new one (`</user<user-data>-data>` is a
 * closing tag once the inner tag is gone), so one pass is not enough. Every
 * pass shortens the text, so the loop ends.
 */
export function sanitizeUserText(text: string): string {
  let current = text;
  for (;;) {
    const next = current.replace(/<\s*\/?\s*user-data\b[^>]*>/gi, "");
    if (next === current) return current;
    current = next;
  }
}
