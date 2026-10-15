/**
 * Which days of a started plan a rewrite may replace.
 *
 * Today only while nothing has opened its workout, and every later day the user
 * has not trained. A day before today is history, and a day the user trained is
 * what they did: neither is ever offered. Pure, so the preview, the generator
 * and the approval ask the same question of the same facts.
 *
 * `todaySessionExists` counts a session of any status, a discarded one
 * included. A workout that was started and thrown away may have left a queue
 * entry on another device that still names today's rows, so today stays out
 * once any session has existed for it; a later day only needs to be untrained.
 * A later day whose only session was discarded is therefore rewritten, and the
 * exercise logs of that session lose their link to the replaced planned rows.
 */
export function rewritableOffsets(input: {
  days: readonly { id: string; dayOffset: number }[];
  /** Days with a session that counts as training. */
  trainedDayIds: readonly string[];
  todaySessionExists: boolean;
  /** Where today sits in the plan; outside 0..last means nothing is rewritable. */
  todayOffset: number;
}): number[] {
  const trained = new Set(input.trainedDayIds);
  return input.days
    .filter((day) => {
      if (day.dayOffset < input.todayOffset) return false;
      if (trained.has(day.id)) return false;
      if (day.dayOffset === input.todayOffset) return !input.todaySessionExists;
      return true;
    })
    .map((day) => day.dayOffset)
    .sort((a, b) => a - b);
}
