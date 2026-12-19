import type { AllowedActionKind } from "@/domain/planning/contract";
import type { TargetBundle } from "@/domain/planning/edit-permissions";
import type { Unit } from "@/domain/progression/policies";
import type { ReasonCode } from "@/lib/reviews/contract";
import { formatTarget } from "@/lib/workouts/target-copy";

/**
 * One sentence per reason code (PRODUCT_SPEC §16: every decision carries a
 * reason code and a human explanation; the AI may reword it, never invent it).
 *
 * A `Record` over the closed list rather than a switch with a default, so a
 * reason code added to the contract fails to compile here instead of reaching
 * the user as a blank row. Its exhaustiveness test walks `REASON_CODES` and
 * asks each template for a sentence.
 *
 * The wording is deliberately plain: no policy names, no "AMRAP", no RIR. The
 * numbers come from the arguments when the caller has them and the sentence
 * still reads without them, because a blocked action often has nothing to name
 * — "this is not on offer" is the whole message.
 */

export type ExplanationArgs = {
  exerciseName?: string | null | undefined;
  /** The day's own name, e.g. `Upper`. */
  dayName?: string | null | undefined;
  /** The day's offset within the cycle; rendered as a human day number. */
  dayIndex?: number | null | undefined;
  /** Where a never-trained day could move to. */
  restDayIndex?: number | null | undefined;
  /** The targets the sentence is about — what is proposed, or what stands. */
  targets?: TargetBundle | null | undefined;
  unit?: Unit | undefined;
  /** Completed sessions of this exercise inside the cycle. */
  sessions?: number | null | undefined;
  stallCount?: number | null | undefined;
  /** Average check-in soreness, on the five-point scale. */
  soreness?: number | null | undefined;
  estimatedMinutes?: number | null | undefined;
  averageMinutes?: number | null | undefined;
  /** How many exercises the day carries. */
  exercises?: number | null | undefined;
  /** Approved inspiration exercises the next cycle could add. */
  inspirationCount?: number | null | undefined;
  /**
   * The exercise a refresh would put in this one's place.
   *
   * Optional like every other argument: the same reason code is read before the
   * candidates are ranked — when the classifier says a swap is due — and again
   * once one is chosen, and both sentences have to read.
   */
  replacementName?: string | null | undefined;
  /** Consecutive cycles that have planned this exercise. */
  tenureCycles?: number | null | undefined;
  /** Sessions of this cycle that planned it and ticked none of its sets. */
  skippedSessions?: number | null | undefined;
  /**
   * The move the sentence explains, and whether the review offers it.
   *
   * One reason code can both refuse a move and explain one on offer:
   * `no_change_needed` blocks a change nothing called for, and is also why
   * "leave it as it is" stands. The refusal's wording read as a refusal on a
   * move marked ready, so an offered move gets its own sentence.
   */
  action?: AllowedActionKind | undefined;
  offered?: boolean | undefined;
  /**
   * Why a held position keeps or resets its time without anything being
   * missed: it is at the ceiling holds grow to, or it was held with more
   * weight and builds back up from what it held there.
   */
  holdStep?: "ceiling" | "heavier" | undefined;
};

export const EXPLANATIONS: Record<ReasonCode, (args: ExplanationArgs) => string> = {
  every_set_hit: (args) =>
    `${subject(args)} hit every set last cycle, so the weight goes up${to(args)}.`,
  amrap_beat_target: (args) =>
    `${subject(args)} beat its target on the last set, so the weight goes up${to(args)}.`,
  top_of_range: (args) =>
    `${subject(args)} reached the top of its rep range in every set, so it steps up${to(args)}.`,
  held_full_time: (args) =>
    `${subject(args)} was held for the full time in every set, so the hold gets longer${to(args)}.`,
  rep_climb: (args) =>
    args.action === "keep"
      ? `${subject(args)} was clean last cycle, so the rep target goes up while the weight stays${at(args)}.`
      : `${subject(args)} was clean last cycle, so the rep target goes up${to(args)}.`,
  missed_target: (args) =>
    `${subject(args)} came up short of its target, so it stays where it is${at(args)}.`,
  stalled: (args) =>
    `${subject(args)} has not moved for ${sessionRun(args.stallCount)}, so something about it is worth changing.`,
  deload_due: (args) =>
    `${subject(args)} has stalled long enough that backing off beats pushing on${to(args)}.`,
  pain_reported: (args) =>
    args.exerciseName == null || args.exerciseName === ""
      ? "Pain was flagged this cycle, so nothing is added until it has settled."
      : `Pain was flagged on ${args.exerciseName}, so nothing is added to it until that has settled.`,
  felt_hard: (args) =>
    `${subject(args)} felt hard on its last set, so the weight stays or comes down a step instead of going up${at(args)}.`,
  insufficient_history: (args) => insufficientHistory(args),
  progression_off: (args) =>
    `${subject(args)} progresses by hand, so the app changes none of its targets.`,
  bodyweight_max_sets: (args) =>
    `${subject(args)} is already at ${setCount(args.targets)}, so more sets are no longer the way forward. Added load or a harder movement is.`,
  workout_never_done: (args) =>
    `${dayName(args)} was never trained this cycle, so it may sit better${onRestDay(args)}.`,
  workouts_ran_long: (args) =>
    `${dayName(args)} ${ranLong(args)}, so a shorter workout would fit the time you have.`,
  soreness_high: (args) =>
    args.soreness == null
      ? "Soreness ran high this cycle, so an extra easy day is worth taking."
      : `Soreness averaged ${format(args.soreness)} out of 5 this cycle, so an extra easy day is worth taking.`,
  rep_range_unchanged: () =>
    "The rep range stays as it is; nothing in this cycle points to a different one.",
  no_change_needed: (args) => noChangeNeeded(args),
  inspiration_pipeline_absent: () =>
    "Suggested new exercises are not available yet, so there is nothing to add from them.",
  no_inspiration_approved: () =>
    "Nothing in your inspiration inbox is approved yet, so there is no new exercise to add from it.",
  inspiration_available: (args) => inspirationAvailable(args),
  keep_structure: () =>
    "The days and their order worked, so the next cycle keeps the same shape.",
  refresh_due_tenure: (args) =>
    `${subject(args)} has been in your plan for ${cycleRun(args.tenureCycles)}${forSomethingElse(args)}.`,
  refresh_due_disliked: (args) =>
    `You marked ${subjectLower(args)} as one you would rather not do${forSomethingElse(args)}.`,
  refresh_due_skipped: (args) =>
    `${subject(args)} was skipped in ${skipRun(args.skippedSessions)} this cycle${forSomethingElse(args)}.`,
  refresh_not_due: (args) =>
    `${subject(args)} is still earning its place, so it stays in the plan.`,
  novelty_consistent: () =>
    "You asked to keep the same exercises, so nothing is swapped for variety.",
  compound_preserved: (args) =>
    `${subject(args)} is a main lift, so it stays put. Variety comes from the accessories around it.`,
  no_refresh_candidates: (args) =>
    `${subject(args)} could be due a change, but there is nothing in your library that trains the same movement and fits your setup.`,
};

/** Nothing called for a change: why a move is refused, or why one on offer stands. */
function noChangeNeeded(args: ExplanationArgs): string {
  if (args.offered === true) {
    if (args.action === "keep" && args.holdStep === "ceiling")
      return `${subject(args)} was held for the full time in every set and is as long as a hold grows here, so add weight or move to a harder variation${at(args)}.`;
    if (args.action === "keep" && args.holdStep === "heavier")
      return `${subject(args)} was held with more weight, so the time builds back up from there${at(args)}.`;
    if (args.action === "substitute_exercise")
      return "Nothing in this cycle calls for a swap, but you can still choose a different exercise.";
    if (args.action === "keep")
      return "Nothing in this cycle calls for a change, so the targets stay as they are.";
    if (args.action === "no_change")
      return "Nothing in this cycle calls for a change, so it can stay as it is.";
  }
  return "Nothing in this cycle calls for that change.";
}

/** The sentence for one reason code. Never empty, whatever the caller knows. */
export function explain(reasonCode: ReasonCode, args: ExplanationArgs = {}): string {
  return EXPLANATIONS[reasonCode](args);
}

function subject(args: ExplanationArgs): string {
  const name = args.exerciseName;
  return name == null || name === "" ? "This exercise" : name;
}

/** `bench press`, or `this exercise` mid-sentence where a name is missing. */
function subjectLower(args: ExplanationArgs): string {
  const name = args.exerciseName;
  return name == null || name === "" ? "this exercise" : name;
}

/**
 * ` , so <name> takes its place`, or the plain "time for a change" ending.
 *
 * The same reason code explains the offer and the swap: before the candidates
 * are ranked there is no replacement to name, and once the plan applies one the
 * sentence has to say which exercise arrived.
 */
function forSomethingElse(args: ExplanationArgs): string {
  const replacement = args.replacementName;
  return replacement == null || replacement === ""
    ? ", so it is worth swapping for something else"
    : `, so ${replacement} takes its place`;
}

function cycleRun(tenureCycles: number | null | undefined): string {
  return tenureCycles == null || tenureCycles <= 0
    ? "a while"
    : plural(tenureCycles, "cycle");
}

function skipRun(skippedSessions: number | null | undefined): string {
  return skippedSessions == null || skippedSessions <= 0
    ? "several workouts"
    : plural(skippedSessions, "workout");
}

function dayName(args: ExplanationArgs): string {
  const name = args.dayName;
  if (name != null && name !== "") return name;
  return args.dayIndex == null ? "This workout" : `Day ${String(args.dayIndex + 1)}`;
}

/** ` to 3 sets of 8–12 at 62.5 kg`, or nothing when no target is named. */
function to(args: ExplanationArgs): string {
  const targets = describeTargets(args);
  return targets === null ? "" : ` to ${targets}`;
}

function at(args: ExplanationArgs): string {
  const targets = describeTargets(args);
  return targets === null ? "" : `: ${targets}`;
}

function describeTargets(args: ExplanationArgs): string | null {
  const targets = args.targets;
  if (!targets) return null;
  const empty =
    targets.sets === null &&
    targets.repMin === null &&
    targets.repMax === null &&
    targets.targetLoad === null &&
    targets.targetDurationSeconds === null;
  if (empty) return null;
  // A target in a sentence, in the words every screen writes a target in.
  const timed = targets.targetDurationSeconds !== null;
  return formatTarget(
    {
      sets: targets.sets,
      reps:
        timed || (targets.repMin === null && targets.repMax === null)
          ? null
          : { min: targets.repMin, max: targets.repMax },
      seconds: targets.targetDurationSeconds,
      load: targets.targetLoad,
    },
    args.unit ?? "kg",
    "full",
  );
}

function sessionRun(stallCount: number | null | undefined): string {
  return stallCount == null || stallCount <= 0
    ? "several workouts"
    : plural(stallCount, "workout");
}

function insufficientHistory(args: ExplanationArgs): string {
  const sessions = args.sessions;
  if (sessions == null)
    return `${subject(args)} has too little logged history to base a change on.`;
  if (sessions === 0)
    return `${subject(args)} has no finished workout in this cycle, so there is nothing to base a change on.`;
  return `${subject(args)} has only ${plural(sessions, "finished workout")} in this cycle, which is too little to base a change on.`;
}

function inspirationAvailable(args: ExplanationArgs): string {
  const count = args.inspirationCount;
  if (count == null || count <= 0)
    return "An exercise you approved in your inspiration inbox can be added to this cycle.";
  return `You have ${plural(count, "exercise")} approved in your inspiration inbox for the next cycle to add.`;
}

function setCount(targets: TargetBundle | null | undefined): string {
  const sets = targets?.sets;
  return sets == null ? "as many sets as are useful" : plural(sets, "set");
}

function onRestDay(args: ExplanationArgs): string {
  return args.restDayIndex == null
    ? " on another day"
    : ` on day ${String(args.restDayIndex + 1)}, which was rest`;
}

function ranLong(args: ExplanationArgs): string {
  const average = args.averageMinutes;
  const estimated = args.estimatedMinutes;
  if (average == null) return "ran longer than it was planned to";
  if (estimated == null) return `took about ${format(average)} minutes`;
  return `took about ${format(average)} minutes against the ${format(estimated)} it was planned for`;
}

function plural(count: number, noun: string): string {
  return `${format(count)} ${noun}${count === 1 ? "" : "s"}`;
}

/** Whole numbers read as whole numbers; a mean keeps one decimal. */
function format(value: number | null | undefined): string {
  if (value == null) return "";
  return Number.isInteger(value) ? String(value) : String(Math.round(value * 10) / 10);
}
