import { painFlaggedExerciseIds, type PainFlagLog } from "./coach-edit-bounds";

/**
 * The warning a whole-plan draft carries when it includes an exercise the user
 * flagged pain on.
 *
 * A plan written whole (a reset, a rewrite of the days ahead, a next cycle) is
 * drawn from a candidate pool that does not read pain flags, so it can bring
 * back an exercise that hurt. The exercise stays: the user decides. What the
 * app owes them is to say so, in its own words and from the logs rather than
 * from anything a model wrote, so one sentence names every flagged exercise in
 * the draft and goes first in the draft's warnings.
 *
 * "Flagged" is the one definition the app has (`painFlaggedExerciseIds`): the
 * newest finished session of the exercise in the window flagged pain, so a later
 * session without the flag clears it.
 */
export function painWarningOf(
  exerciseIds: readonly string[],
  logs: readonly PainFlagLog[],
  nameOf: (exerciseId: string) => string | undefined,
  maxLength: number,
): string | null {
  const flagged = painFlaggedExerciseIds(logs);
  const inDraft = [...new Set(exerciseIds)].filter((exerciseId) =>
    flagged.has(exerciseId),
  );
  if (inDraft.length === 0) return null;

  const names = inDraft.flatMap((exerciseId) => {
    const name = nameOf(exerciseId)?.trim();
    return name ? [name] : [];
  });
  const unnamed = inDraft.length - names.length;

  // As many names as fit, the rest counted: a warning has a length limit, and
  // the sentence must never be the one the stored draft refuses.
  for (let listed = names.length; listed > 0; listed -= 1) {
    const sentence = sentenceOf(
      names.slice(0, listed),
      names.length - listed + unnamed,
      inDraft.length,
    );
    if (sentence.length <= maxLength) return sentence;
  }
  return sentenceOf([], inDraft.length, inDraft.length);
}

function sentenceOf(names: readonly string[], rest: number, total: number): string {
  const items =
    names.length === 0
      ? [total === 1 ? "an exercise" : `${String(total)} exercises`]
      : rest > 0
        ? [...names, `${String(rest)} more`]
        : [...names];
  const them = total === 1 ? "it" : "them";
  return `Pain was flagged on ${listOf(items)} last time you trained ${them}, and this plan still includes ${them}. Check ${them} before you approve.`;
}

function listOf(items: readonly string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1)!}`;
}

/**
 * The draft's warnings with `warning` first, general ones trimmed from the end
 * to stay within `maxWarnings`: the pain warning is the one a cap must never
 * drop, and a list past the cap would fail the check a stored draft gets before
 * it goes live. With no warning to place, the list within the cap.
 */
export function withLeadingWarning(
  warnings: readonly string[],
  warning: string | null,
  maxWarnings: number,
): string[] {
  if (warning === null) return warnings.slice(0, maxWarnings);
  return [warning, ...warnings.filter((existing) => existing !== warning)].slice(
    0,
    maxWarnings,
  );
}
