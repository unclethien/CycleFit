/**
 * The engine's reasons as they were worded before the em dashes came out, and
 * the ones reworded since.
 *
 * A prescription's reason is frozen into the workout's target snapshot (and the
 * cycle review's stored metrics) as a template plus its arguments, so rows
 * written earlier still carry the old wording. Each pair here is an old template
 * and the one that replaced it: same `{n}` slots, same meaning. The old text is
 * never written again; it is only read, by `currentWhyTemplate`.
 *
 * Imports nothing, so the engine can use it without a cycle. The new wordings
 * must match what the engine and `effort.ts` say today; the unit test reads the
 * sources to hold them to it.
 */
const LEGACY_WHY_PAIRS: readonly (readonly [legacy: string, current: string])[] = [
  [
    "Captured targets cannot be graded together — no progression or stall inferred.",
    "Last time cannot be compared with this target, so it stays the same.",
  ],
  [
    "Captured targets cannot be graded together, so no progression or stall is inferred.",
    "Last time cannot be compared with this target, so it stays the same.",
  ],
  [
    "Week {0} came up short — run it again: {1} {2} for {3}+ reps.",
    "Week {0} came up short, so run it again: {1} {2} for {3}+ reps.",
  ],
  [
    "Week {0} is the light week — {1} {2} for {3} reps, then the wave starts again.",
    "Week {0} is the light week: {1} {2} for {3} reps, then the wave starts again.",
  ],
  [
    "Every set clean — same weight, {0} sets this time.",
    "Every set was clean. Same weight, {0} sets this time.",
  ],
  [
    "{0} reps in every set — add a set and go back to {1}.",
    "{0} reps in every set. Add a set and go back to {1}.",
  ],
  [
    "No maximum recorded for this exercise yet — log a hard set or set a training max, and the percentages follow.",
    "No maximum recorded for this exercise yet. Log a hard set or set a training max, and the percentages follow.",
  ],
  [
    "{0} % of a {1} {2} {3} is {4} {2} — the first session sets the baseline.",
    "{0} % of a {1} {2} {3} is {4} {2}. The first workout sets the baseline.",
  ],
  [
    "Every set at {0} % — the {1} moves up, so {2} {3} this time.",
    "Every set at {0} %, so the {1} moves up: {2} {3} this time.",
  ],
  [
    "Missed {0} sessions at {1} % — {2} back to {3} {4}, so {5} {4} today.",
    "Missed {0} workouts at {1} %. The {2} goes back to {3} {4}, so {5} {4} today.",
  ],
  [
    "Missed reps at {0} % — same {1} {2} again ({3} of {4} to go).",
    "Missed reps at {0} %. Same {1} {2} again ({3} of {4} to go).",
  ],
  [
    "{0} sets is the ceiling — {1} {2} more at {3} sets instead.",
    "{0} sets is the ceiling, so {1} {2} more at {3} sets instead.",
  ],
  [
    "Stalled {0} sessions — back to {1} sets at {2} {3}.",
    "Stalled {0} workouts. Back to {1} sets at {2} {3}.",
  ],
  [
    "Not every set was clean — {0} sets at {1} {2} again.",
    "Not every set was clean. {0} sets at {1} {2} again.",
  ],
  [
    "Nothing logged yet — this session sets the baseline.",
    "Nothing logged yet. This workout sets the baseline.",
  ],
  [
    "Held every set for the full time — target up by {0}s.",
    "Held every set for the full time. Target up by {0}s.",
  ],
  [
    "Short {0} sessions in a row — back off to {1}s and build up again.",
    "Short {0} workouts in a row. Back off to {1}s and build up again.",
  ],
  [
    "Last time came up short — same target again.",
    "Last time came up short. Same target again.",
  ],
  [
    "Bodyweight — same target again until every set is clean.",
    "Bodyweight: same target again until every set is clean.",
  ],
  [
    "Fixed load — same target again until every set is clean.",
    "Fixed load: same target again until every set is clean.",
  ],
  [
    "{0} sets of {1} at a fixed load — time for a harder variation.",
    "{0} sets of {1} at a fixed load. Time for a harder variation.",
  ],
  [
    "{0} sets of {1} — time to add weight or move to a harder variation.",
    "{0} sets of {1}. Time to add weight or move to a harder variation.",
  ],
  [
    "Bodyweight — every rep last time, so go for {0} this time.",
    "Bodyweight: every rep last time, so go for {0} this time.",
  ],
  [
    "Fixed load — every rep last time, so go for {0} this time.",
    "Fixed load: every rep last time, so go for {0} this time.",
  ],
  [
    "Top of the rep range in every set — {0} {1} more, back to {2} reps.",
    "Top of the rep range in every set. {0} {1} more, back to {2} reps.",
  ],
  [
    "Stalled {0} sessions — deload to {1} {2}.",
    "Stalled {0} workouts. Deload to {1} {2}.",
  ],
  [
    "Same weight — aim for {0} reps this time.",
    "Same weight. Aim for {0} reps this time.",
  ],
  [
    "Last set hit {0} reps — twice the target, so take a double jump of {1} {2}.",
    "Last set hit {0} reps, twice the target, so take a double jump of {1} {2}.",
  ],
  ["Every rep last time — {0} {1} more.", "Every rep last time. {0} {1} more."],
  [
    "Missed reps {0} sessions running — reset to {1} {2} and work back up.",
    "Missed reps {0} workouts running. Reset to {1} {2} and work back up.",
  ],
  [
    "Missed reps — reset to {0} {1} and work back up.",
    "Missed reps. Reset to {0} {1} and work back up.",
  ],
  [
    "Missed reps last time — same weight again ({0} of {1} to go).",
    "Missed reps last time. Same weight again ({0} of {1} to go).",
  ],
  [
    "Your last set felt hard — same weight until it feels right.",
    "Your last set felt hard. Same weight until it feels right.",
  ],
  [
    "Hard two workouts running — down {0} {1}.",
    "Hard two workouts running. Down {0} {1}.",
  ],
  // Reworded when the reasons started saying workout, not session.
  [
    "{0} % of a {1} {2} {3} is {4} {2}. The first session sets the baseline.",
    "{0} % of a {1} {2} {3} is {4} {2}. The first workout sets the baseline.",
  ],
  [
    "Missed {0} sessions at {1} %. The {2} goes back to {3} {4}, so {5} {4} today.",
    "Missed {0} workouts at {1} %. The {2} goes back to {3} {4}, so {5} {4} today.",
  ],
  [
    "Stalled {0} sessions. Back to {1} sets at {2} {3}.",
    "Stalled {0} workouts. Back to {1} sets at {2} {3}.",
  ],
  [
    "Nothing logged yet. This session sets the baseline.",
    "Nothing logged yet. This workout sets the baseline.",
  ],
  [
    "Short {0} sessions in a row. Back off to {1}s and build up again.",
    "Short {0} workouts in a row. Back off to {1}s and build up again.",
  ],
  [
    "Stalled {0} sessions. Deload to {1} {2}.",
    "Stalled {0} workouts. Deload to {1} {2}.",
  ],
  [
    "Missed reps {0} sessions running. Reset to {1} {2} and work back up.",
    "Missed reps {0} workouts running. Reset to {1} {2} and work back up.",
  ],
  // Said for a slot whose sets differ, before it spoke in a lifter's words.
  [
    "Individual warm-up or varying set targets use manual progression so one repeated target cannot replace the sequence.",
    "These sets have targets of their own. You set each one yourself; the app will not raise them for you.",
  ],
  /*
   * A pain hold from before its wording last changed. The current text has no
   * dash; this older one did, and nothing reads it by identity, so it is only
   * ever displayed.
   */
  [
    "Pain was flagged last time — same target, nothing added until it is clear.",
    "Pain was flagged last time, so the target is held, not raised. Keep it, or go easier if it still hurts.",
  ],
];

/** Old template to the one that replaced it. */
export const LEGACY_WHY_TEMPLATES: ReadonlyMap<string, string> = new Map(
  LEGACY_WHY_PAIRS,
);

/**
 * What `withStartingLoadSource` appends to a template: a space, the slot of the
 * argument that carries where the weight came from, and a full stop.
 */
const SOURCE_SUFFIX = / \{\d+\}\.$/;

/**
 * The template as the engine words it today. A template that was never
 * reworded, or one this build has never heard of, comes back as it is.
 *
 * A reason with the starting-weight source appended is a stored template of its
 * own (the old template, then the source slot), so its head is looked up and the
 * slot put back.
 */
export function currentWhyTemplate(template: string): string {
  const direct = LEGACY_WHY_TEMPLATES.get(template);
  if (direct !== undefined) return direct;

  const suffix = SOURCE_SUFFIX.exec(template);
  if (suffix === null) return template;
  const head = LEGACY_WHY_TEMPLATES.get(template.slice(0, suffix.index));
  return head === undefined ? template : `${head}${suffix[0]}`;
}
