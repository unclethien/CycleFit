/**
 * Said after a reply whose proposal could not be recorded because the plan
 * moved while the model was answering.
 */
export const PLAN_MOVED_NOTE = "The plan changed while I was answering. Ask me again.";

/**
 * The wording before the em dashes came out. The note is stored at the end of
 * the coach's message, so a reply written earlier still ends with it; it is only
 * read, by `currentCoachText`, and never written again.
 */
const LEGACY_PLAN_MOVED_NOTE = "The plan changed while I was answering — ask me again.";

/** A stored coach message with the note it ends in worded as it is today. */
export function currentCoachText(text: string): string {
  return text.endsWith(LEGACY_PLAN_MOVED_NOTE)
    ? `${text.slice(0, -LEGACY_PLAN_MOVED_NOTE.length)}${PLAN_MOVED_NOTE}`
    : text;
}
