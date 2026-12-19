/*
 * Derived from openGym
 * (arvids-unavailable/openGym@c42ba6b98e3776af5981f20c05ba392238799670,
 * frontend/src/lib/progression.js — readSession, sessionsFor, stallCount,
 * nextPrescription, applyPrescription), licensed AGPL-3.0-or-later; see
 * NOTICE.md.
 *
 * Adapted: types and a discriminated session union; the caller passes this
 * exercise's own entries instead of openGym's whole store, so the engine reads
 * no global state and the adapter decides what counts as history; fields are
 * spelled out (`seconds`, `weight`, `reps`) to match the rest of CycleFit; a
 * timed deload snaps to the exercise's own increment, where openGym snapped to
 * the 5 s default whatever the plan said.
 *
 * Everything here is a pure function of the workout history. Nothing writes
 * back into a finished workout: the log is what happened, and the next
 * prescription is derived from it every time it is needed. Changing a strategy
 * — or fixing a mistyped set — immediately produces the right next target, with
 * no stored counters to drift out of sync.
 *
 * Reading a session honestly is the whole game:
 *   · a set checked off with at least its target reps  → hit
 *   · a set checked off with fewer reps                → miss
 *   · a set never checked off                          → miss (not performed)
 *   · fewer sets than prescribed                       → miss
 * So a session that fell apart can never advance the load as though it had
 * succeeded.
 */

import { fromKilograms, snapToLoadQuantum } from "@/lib/workouts/load-units";

import { currentWhyTemplate } from "./legacy-why";
import { trainingMaxOf } from "./one-rm";
import {
  DEFAULT_PERCENT_OF_MAX,
  DEFAULT_SEC_INCREMENT,
  DEFAULT_TM_WORK_PERCENT,
  DELOAD_AFTER,
  DELOAD_FACTOR,
  MAX_BW_SETS,
  MAX_SETS,
  PERCENT_OF_MAX_BOUNDS,
  WAVE_DELOAD_WEEK,
  WAVE_SCHEDULE,
  defaultIncrement,
  modeOf,
  policyFor,
  repStep,
  type PRESCRIPTION_KINDS,
  type Policy,
  type SessionMode,
  type Unit,
} from "./policies";

/** One logged set, in whatever unit the caller is working in. */
export type LoggedSet = {
  /** Checked off. An unchecked set was not performed, whatever it holds. */
  done: boolean;
  /** External load. 0 or absent means bodyweight — nothing to add or remove. */
  weight?: number | null | undefined;
  reps?: number | null | undefined;
  seconds?: number | null | undefined;
};

/** What was prescribed for a session, when the log recorded it. */
export type SessionTarget = {
  mode?: SessionMode | undefined;
  sets?: number | null | undefined;
  reps?: number | null | undefined;
  seconds?: number | null | undefined;
};

/**
 * The hold for a last workout that cannot be set against a target: one logged
 * outside the plan, one with mixed or manual targets, or one whose targets were
 * set for another exercise. One sentence that is true for each of those.
 */
export const NON_EVALUABLE_WHY =
  "Last time cannot be compared with this target, so it stays the same.";

/**
 * The hold for a double-progression session that reached its own rep goal short
 * of the top of the range. The cycle review recognises it by its exact text,
 * like the other holds, to tell a rep climb from a miss. A miss keeps the
 * older "Same weight" template below, which stored snapshots already carry.
 */
export const REP_CLIMB_HOLD_WHY =
  "Every set reached its reps. Same weight, aim for {0} reps this time.";

/**
 * The four sentences a wave prescription says, exported because the week they
 * name is how a later session finds its place in the wave: the workout freezes
 * the template and its arguments into the session's target, and
 * `waveWeekShown` reads the week back out of it, by policy and argument rather
 * than by wording. The week has to stay the first argument of every one of these,
 * and sessions already frozen carry the old wording, which `legacy-why.ts` maps
 * to the current one.
 */
export const WAVE_FIRST_WHY =
  "Wave week {0}: ramp {1} of a {2} {3} training max, then {4} {3} for {5}+ reps.";
export const WAVE_UP_WHY =
  "Wave week {0}: ramp {1} of the training max, then {2} {3} for {4}+ reps.";
export const WAVE_REPEAT_WHY =
  "Week {0} came up short, so run it again: {1} {2} for {3}+ reps.";
export const WAVE_LIGHT_WHY =
  "Week {0} is the light week: {1} {2} for {3} reps, then the wave starts again.";

const WAVE_WEEK_TEMPLATES: ReadonlySet<string> = new Set([
  WAVE_FIRST_WHY,
  WAVE_UP_WHY,
  WAVE_REPEAT_WHY,
  WAVE_LIGHT_WHY,
]);

/**
 * The wave week (1 to 4) a frozen prescription names, or null when it names
 * none: another rule's reason, a pain hold, a weight the lifter or Kai chose, a
 * wave row with no maximum to work from, or a session from before the exercise
 * was on a wave.
 *
 * A wave answer is a prescription under the `wave` policy whose reason has the
 * week, an integer from 1 to 4, as its first argument. The reasons that stand
 * in for a wave answer (a pain hold, a chosen weight, a target that could not be
 * graded, a missing maximum) keep the policy but carry no argument, so the
 * week is read from the policy and the argument rather than from the wording,
 * which can then change without every user losing their place. A reason that is
 * one of the four templates is recognised on its own as well.
 */
export function waveWeekShown(
  shown:
    | {
        policy?: string | null | undefined;
        why?: readonly (string | number)[] | null | undefined;
      }
    | null
    | undefined,
): number | null {
  const why = shown?.why;
  if (!shown || !why) return null;
  const week = why[1];
  if (
    typeof week !== "number" ||
    !Number.isInteger(week) ||
    week < 1 ||
    week > WAVE_SCHEDULE.length
  )
    return null;
  const named =
    typeof why[0] === "string" && WAVE_WEEK_TEMPLATES.has(currentWhyTemplate(why[0]));
  return shown.policy === "wave" || named ? week : null;
}

/**
 * The two sentences that promise one more set. The engine says them and the
 * cycle review acts on them (`increase_sets`), but a workout in progress keeps
 * the plan's set count, so `in-cycle.ts` recognises these by their exact text
 * and says something true there instead. It only reads a live prescription, so
 * the older wording stored snapshots carry (`legacy-why.ts`) never reaches it.
 */
export const VOLUME_ADD_SET_WHY =
  "Every set was clean. Same weight, {0} sets this time.";
export const BODYWEIGHT_ADD_SET_WHY =
  "{0} reps in every set. Add a set and go back to {1}.";

/**
 * Said when the plan already has more sets than the session being read used,
 * which is how an extra set the cycle review added arrives: the sets are there,
 * so the reps start again at the bottom of the range instead of asking for
 * another set. No em-dash, like the other wording added since.
 */
export const BODYWEIGHT_NEW_SET_WHY =
  "Extra set added. {0} sets this time, back to {1} reps.";

/**
 * The hold a held position gets at its ceiling (`ExerciseConfig.maxSeconds`).
 * Exported because the cycle review recognises it by its exact text and reads
 * it as nothing to change rather than as a target that came up short.
 */
export const HOLD_CEILING_WHY =
  "Held {0}s on every set. Add weight or move to a harder variation.";

/**
 * Said when the last workout held a position with more added weight than the
 * one before it: the time starts again from what was held at the new weight.
 * Not a miss and not a deload, so the streak of short workouts starts over
 * here, and the cycle review recognises it by its exact text.
 */
export const HEAVIER_HOLD_WHY = "Heavier hold. Build back up from {0}s.";

export type TargetEvaluation = "graded" | "legacy-unknown" | "non-evaluable";

/** One finished session of a single exercise. */
export type LoggedEntry = {
  /** ISO date, for ordering and for explaining a stall. */
  date: string;
  evaluation?: TargetEvaluation | undefined;
  target?: SessionTarget | null | undefined;
  sets: readonly LoggedSet[];
};

/** The plan for an exercise: what a policy reads and may revise. */
export type ExerciseConfig = {
  mode?: SessionMode | undefined;
  policy?: Policy | null | undefined;
  sets?: number | null | undefined;
  /** The rep target — the top of the range for double progression. */
  reps?: number | null | undefined;
  repsMin?: number | null | undefined;
  repsMax?: number | null | undefined;
  seconds?: number | null | undefined;
  /**
   * The longest hold time progression grows to on its own. Null or absent
   * means no ceiling, which is how a `timed` exercise progresses. A goal
   * already above it is held, never lowered.
   */
  maxSeconds?: number | null | undefined;
  /** Per-exercise load step; falls back to `defaultIncrement`. */
  increment?: number | null | undefined;
  perSide?: boolean | undefined;
  /** Drives the default increment — lower-body lifts take the bigger jump. */
  isUpper?: boolean | undefined;
  /**
   * Adapted: progress reps and sets only, whatever the bar holds. Takes the
   * path bodyweight work takes, but keeps the logged weight instead of forcing
   * zero — for the accessory where adding load is impractical and the plan says
   * so explicitly rather than by logging nothing.
   */
  repsOnly?: boolean | undefined;
  /**
   * The maximum the percentage policies take their share of, in KILOGRAMS —
   * the user's best stored estimate for this exercise. In kilograms because
   * that is the only unit the column stores and the engine is the one place
   * that knows which unit it is working in; it converts once, on read.
   *
   * Null when the exercise has no estimate yet, which is a `first`
   * prescription that says a reference is needed rather than a guess.
   */
  referenceMaxKg?: number | null | undefined;
  /**
   * `planned_exercises.training_max_kg`: the reference the person set, in
   * kilograms. Overrides `referenceMaxKg` wherever a policy reads a maximum.
   */
  trainingMaxKg?: number | null | undefined;
  /** The share of the reference the working sets are taken at, 0.3 to 1. */
  percentOfMax?: number | null | undefined;
  /**
   * Sessions of this exercise that went well so far, which is what tells a wave
   * which of its four weeks is next: a miss or a session pain cut short does
   * not advance it. Defaults to the sessions the engine was shown that were a
   * hit; a caller that can see further back than those passes the count.
   */
  sessionIndex?: number | undefined;
};

type SessionBase = {
  date: string;
  weight: number;
  ok: boolean;
  evaluation?: TargetEvaluation | undefined;
  /**
   * A hold done with more added weight than the workout before it, with work
   * to rebuild from (`sessionsFor` sets it). It starts a new baseline, so it
   * ends a run of short workouts rather than adding to one.
   */
  rebased?: boolean | undefined;
};

export type RepsSession = SessionBase & {
  mode: "reps" | "cardio";
  goal: number;
  reps: number[];
  /** The dimension bodyweight work grows: how many sets were logged. */
  count: number;
  low: number;
  /** Greyskull's final set. */
  amrap: number;
};

export type TimeSession = SessionBase & {
  mode: "time";
  goal: number;
  held: number[];
  best: number;
  /**
   * The heaviest load on a completed set with a positive duration, 0 for an
   * unweighted hold, null when none qualifies. Never the load an unfinished set was asked for.
   */
  heaviest: number | null;
  /** Positive durations of the completed sets at `heaviest`. */
  heavyHeld: number[];
};

export type Session = RepsSession | TimeSession;

export type PrescriptionKind = (typeof PRESCRIPTION_KINDS)[number];

/**
 * A message template plus its arguments, rendered by
 * `src/lib/progression/why-copy.ts`. Kept apart from the copy so the engine
 * stays free of presentation and a rule can always answer "why this number?".
 */
export type WhyTemplate = readonly [string, ...(string | number)[]];

export type Prescription = {
  policy: Policy;
  kind: PrescriptionKind;
  weight?: number | undefined;
  reps?: number | undefined;
  sets?: number | undefined;
  seconds?: number | undefined;
  why?: WhyTemplate | undefined;
};

export type PrescriptionInput = {
  config: ExerciseConfig;
  /** This exercise's finished sessions, oldest first. */
  entries: readonly LoggedEntry[];
  unit?: Unit | undefined;
  /** The cycle-wide default, used when the exercise states no policy. */
  cyclePolicy?: Policy | null | undefined;
};

/**
 * Snap to a loadable multiple of the step, then to the quantum a load is stored
 * at, so a prescription and the same weight read back from a set agree.
 */
export function snap(value: number, step: number): number {
  if (!(step > 0)) return snapToLoadQuantum(value);
  return snapToLoadQuantum(Math.round(value / step) * step);
}

/**
 * Back off by `DELOAD_FACTOR`, landing on something you can actually load.
 * Rounding to the nearest step keeps the cut close to the intended 10 %, but on
 * small weights the nearest step can be the weight you started from — so a
 * deload that did not actually reduce anything takes one step down instead.
 * Never goes below a single step.
 */
function deloadTo(current: number, step: number): number {
  let next = snap(current * DELOAD_FACTOR, step);
  if (next >= current) next = snap(current - step, step);
  return Math.max(step, next);
}

const num = (value: number | null | undefined): number => value ?? 0;

const positive = (value: number | null | undefined): number | null =>
  value != null && isFinite(value) && value > 0 ? value : null;

/**
 * Said instead of a number when a percentage policy has nothing to be a
 * percentage of. Not a guess and not a zero: a share of an unknown maximum is
 * the one prescription that cannot be derived from the log.
 */
export const NEEDS_REFERENCE_WHY: WhyTemplate = [
  "No maximum recorded for this exercise yet. Log a hard set or set a training max, and the percentages follow.",
];

/**
 * The maximum a percentage policy works from, in the engine's unit.
 *
 * The plan's training max wins wherever it is stated: it is the number the
 * person chose, and a stored estimate that crept up after one good set must not
 * quietly raise a scheme they set deliberately. With none stated, `percentage`
 * reads the estimate itself while the training-max policies discount it first —
 * that discount is the whole point of a training max (`one-rm.ts`).
 */
function referenceLoad(
  policy: Policy,
  config: ExerciseConfig,
  unit: Unit,
): number | null {
  const stated = positive(config.trainingMaxKg);
  const estimate = positive(config.referenceMaxKg);
  const kg = stated ?? (policy === "percentage" ? estimate : trainingMaxOf(estimate));
  return kg === null ? null : fromKilograms(kg, unit);
}

/** The share of the reference to work at, floored and capped. */
function percentOf(config: ExerciseConfig, fallback: number): number {
  const stated = positive(config.percentOfMax) ?? fallback;
  return Math.min(
    PERCENT_OF_MAX_BOUNDS.max,
    Math.max(PERCENT_OF_MAX_BOUNDS.min, stated),
  );
}

/** A share of a reference, snapped to something loadable and never below one step. */
function workingLoad(reference: number, percent: number, step: number): number {
  return Math.max(step, snap(reference * percent, step));
}

const pct = (percent: number): number => Math.round(percent * 100);

/** The rep target the plan states, or nothing — a percentage rule invents none. */
function repTarget(
  config: ExerciseConfig,
  last: Session | undefined,
): number | undefined {
  const goal = num(config.reps) || (last && last.mode !== "time" ? last.goal : 0);
  return goal > 0 ? goal : undefined;
}

/**
 * `percentage` and `tm`: every working set is a share of a maximum.
 *
 * The maximum is evidence, not a counter — it is read fresh from the stored
 * estimate every time — so a clean session prescribes one loadable step above
 * the share, which is what raising the reference by the increment comes to once
 * the numbers are snapped. Two missed sessions cut the reference itself by
 * `DELOAD_FACTOR` rather than trimming the day's weight, because a share that
 * keeps being missed is a statement about the maximum it came from.
 */
function percentagePrescription(args: {
  policy: "percentage" | "tm";
  config: ExerciseConfig;
  unit: Unit;
  increment: number;
  sessions: readonly Session[];
}): Prescription {
  const { policy, config, unit, increment, sessions } = args;
  const reference = referenceLoad(policy, config, unit);
  if (reference === null) return { policy, kind: "first", why: NEEDS_REFERENCE_WHY };

  const percent = percentOf(
    config,
    policy === "tm" ? DEFAULT_TM_WORK_PERCENT : DEFAULT_PERCENT_OF_MAX,
  );
  const share = pct(percent);
  const target = workingLoad(reference, percent, increment);
  const last = sessions[sessions.length - 1];
  const reps = repTarget(config, last);
  const noun = policy === "tm" ? "training max" : "estimated max";

  if (!last) {
    return {
      policy,
      kind: "first",
      weight: target,
      reps,
      why: [
        "{0} % of a {1} {2} {3} is {4} {2}. The first workout sets the baseline.",
        share,
        reference,
        unit,
        noun,
        target,
      ],
    };
  }

  if (last.ok) {
    const raised = workingLoad(reference + increment, percent, increment);
    const weight = raised > target ? raised : snap(target + increment, increment);
    return {
      policy,
      kind: "up",
      weight,
      reps,
      why: [
        "Every set at {0} %, so the {1} moves up: {2} {3} this time.",
        share,
        noun,
        weight,
        unit,
      ],
    };
  }

  const stalls = stallCount(sessions);
  const deloadAt = DELOAD_AFTER[policy];
  if (stalls >= deloadAt) {
    const cut = deloadTo(reference, increment);
    const weight = workingLoad(cut, percent, increment);
    return {
      policy,
      kind: "deload",
      weight,
      reps,
      why: [
        "Missed {0} workouts at {1} %. The {2} goes back to {3} {4}, so {5} {4} today.",
        stalls,
        share,
        noun,
        cut,
        unit,
        weight,
      ],
    };
  }

  return {
    policy,
    kind: "hold",
    weight: target,
    reps,
    why: [
      "Missed reps at {0} %. Same {1} {2} again ({3} of {4} to go).",
      share,
      target,
      unit,
      deloadAt - stalls,
      deloadAt,
    ],
  };
}

/**
 * `wave`: four weeks that repeat, driven by the calendar rather than by
 * success.
 *
 * The week is the number of sessions that went well, taken modulo four, so a
 * missed week is repeated instead of advanced (the miss counts for nothing, and
 * the next prescription lands on the same week) and a corrected log lands on the
 * right week. The wave has no deload to bring forward, since its light week is
 * already scheduled, and that week itself comes back as `deload` because that
 * is what the plan and the review both call a week that takes weight off.
 *
 * `config.sessionIndex` is that count when the caller has one the sessions it
 * hands in cannot give (`toPrescriptionInput` reads it off the weeks the
 * workouts froze, because the sessions it is given are a window of the most
 * recent ones). Without it the count is read off the sessions shown.
 *
 * One weight for a ramp of three: the engine prescribes the top set, which is
 * the set the scheme is judged by and the one taken for as many reps as
 * possible, and names the ramp underneath it in the `why`.
 */
function wavePrescription(args: {
  config: ExerciseConfig;
  unit: Unit;
  increment: number;
  sessions: readonly Session[];
}): Prescription {
  const { config, unit, increment, sessions } = args;
  const policy: Policy = "wave";
  const trainingMax = referenceLoad(policy, config, unit);
  if (trainingMax === null) return { policy, kind: "first", why: NEEDS_REFERENCE_WHY };

  const last = sessions[sessions.length - 1];
  const missed = last !== undefined && !last.ok;
  const done = config.sessionIndex ?? sessions.filter((session) => session.ok).length;
  // The modulo is written to stay non-negative for a caller that hands in a
  // negative count.
  const weeks = WAVE_SCHEDULE.length;
  const index = ((done % weeks) + weeks) % weeks;
  const week = WAVE_SCHEDULE[index]!;
  const number = index + 1;
  const top = week.ramp[week.ramp.length - 1]!;
  const weight = workingLoad(trainingMax, top, increment);
  const ramp = week.ramp
    .slice(0, -1)
    .map((share) => `${String(pct(share))} %`)
    .join(" then ");

  if (!last) {
    return {
      policy,
      kind: "first",
      weight,
      reps: week.reps,
      why: [WAVE_FIRST_WHY, number, ramp, trainingMax, unit, weight, week.reps],
    };
  }

  if (missed) {
    return {
      policy,
      kind: "hold",
      weight,
      reps: week.reps,
      why: [WAVE_REPEAT_WHY, number, weight, unit, week.reps],
    };
  }

  if (index === WAVE_DELOAD_WEEK) {
    return {
      policy,
      kind: "deload",
      weight,
      reps: week.reps,
      why: [WAVE_LIGHT_WHY, number, weight, unit, week.reps],
    };
  }

  return {
    policy,
    kind: "up",
    weight,
    reps: week.reps,
    why: [WAVE_UP_WHY, number, ramp, weight, unit, week.reps],
  };
}

/**
 * `volume`: the same weight for one more set, until the sets run out.
 *
 * Load is the last thing to move, not the first: a clean session buys a set,
 * and only at `MAX_SETS` — where more volume stops being the answer — does the
 * weight go up and the sets drop back to where the plan started them.
 */
function volumePrescription(args: {
  config: ExerciseConfig;
  unit: Unit;
  increment: number;
  sessions: readonly Session[];
  last: RepsSession;
}): Prescription {
  const { config, unit, increment, sessions, last } = args;
  const policy: Policy = "volume";
  const weight = last.weight;
  const start = Math.min(MAX_SETS, Math.max(1, num(config.sets) || last.count || 1));
  const current = Math.min(MAX_SETS, Math.max(start, last.count || start));
  const reps = repTarget(config, last);

  if (last.ok) {
    if (current < MAX_SETS) {
      const sets = current + 1;
      return {
        policy,
        kind: "up",
        weight,
        sets,
        reps,
        why: [VOLUME_ADD_SET_WHY, sets],
      };
    }
    const heavier = snap(weight + increment, increment);
    return {
      policy,
      kind: "up",
      weight: heavier,
      sets: start,
      reps,
      why: [
        "{0} sets is the ceiling, so {1} {2} more at {3} sets instead.",
        MAX_SETS,
        increment,
        unit,
        start,
      ],
    };
  }

  const stalls = stallCount(sessions);
  const deloadAt = DELOAD_AFTER.volume;
  if (stalls >= deloadAt) {
    const deloaded = deloadTo(weight, increment);
    return {
      policy,
      kind: "deload",
      weight: deloaded,
      sets: start,
      reps,
      why: [
        "Stalled {0} workouts. Back to {1} sets at {2} {3}.",
        stalls,
        start,
        deloaded,
        unit,
      ],
    };
  }

  return {
    policy,
    kind: "hold",
    weight,
    sets: current,
    reps,
    why: ["Not every set was clean. {0} sets at {1} {2} again.", current, weight, unit],
  };
}

/** The config read as a target, for history that never recorded its own. */
export function configTarget(config: ExerciseConfig): SessionTarget {
  return {
    mode: config.mode,
    sets: config.sets,
    reps: config.reps,
    seconds: config.seconds,
  };
}

/**
 * Reduce one finished session to what a policy needs to judge it.
 *
 * A session logged before CycleFit recorded its prescription has no target of
 * its own. Judging those against nothing would score every past session as a
 * miss — and then greet a long-standing user with "missed reps 11 sessions
 * running, deload". So an entry without its own target is judged against
 * `fallback`, the exercise's current plan.
 */
export function readSession(
  entry: LoggedEntry,
  fallback?: SessionTarget | null | undefined,
): Session {
  const target = entry.target ?? fallback ?? {};
  const mode = modeOf({ mode: target.mode });
  const sets = entry.sets;
  const planned = num(target.sets) || sets.length;
  const enough = sets.length >= planned;
  // A session with nothing ticked read 0 here and so looked like bodyweight work.
  // With no performed set the load the sets were planned at is the lifter's
  // load; a performed set logged at 0 is still bodyweight.
  const performed = sets.filter((set) => set.done);
  const weight = Math.max(
    0,
    ...(performed.length > 0 ? performed : sets).map((set) => num(set.weight)),
  );

  if (mode === "time") {
    const goal = num(target.seconds);
    const held = sets.map((set) => (set.done ? num(set.seconds) : 0));
    const timed = performed.filter((set) => num(set.seconds) > 0);
    const heaviest = timed.length
      ? Math.max(0, ...timed.map((set) => num(set.weight)))
      : null;
    const heavyHeld =
      heaviest === null
        ? []
        : timed
            .filter((set) => sameLoad(num(set.weight), heaviest))
            .map((set) => num(set.seconds));
    return {
      date: entry.date,
      evaluation: entry.evaluation,
      mode,
      goal,
      held,
      weight,
      heaviest,
      heavyHeld,
      best: Math.max(0, ...held),
      ok:
        entry.evaluation !== "non-evaluable" &&
        goal > 0 &&
        enough &&
        held.length > 0 &&
        held.every((h) => h >= goal),
    };
  }

  const goal = num(target.reps);
  const reps = sets.map((set) => (set.done ? num(set.reps) : 0));
  return {
    date: entry.date,
    evaluation: entry.evaluation,
    mode,
    goal,
    reps,
    weight,
    count: reps.length,
    low: reps.length ? Math.min(...reps) : 0,
    amrap: reps.length ? reps[reps.length - 1]! : 0,
    ok:
      entry.evaluation !== "non-evaluable" &&
      goal > 0 &&
      enough &&
      reps.length > 0 &&
      reps.every((r) => r >= goal),
  };
}

/**
 * Every past session for one exercise, oldest first. A session where nothing
 * was checked off never happened as far as a policy is concerned.
 */
export function sessionsFor(
  entries: readonly LoggedEntry[],
  fallback?: SessionTarget | null | undefined,
): Session[] {
  return markHeavierHolds(
    entries.filter(isPerformed).map((entry) => readSession(entry, fallback)),
  );
}

/** Loads within rounding of each other, whichever unit they were converted to. */
const LOAD_TOLERANCE = 1e-6;

function sameLoad(a: number, b: number): boolean {
  return Math.abs(a - b) < LOAD_TOLERANCE;
}

/**
 * Marks each hold done heavier than the hold before it.
 *
 * The comparison is with the latest earlier hold that completed a set, its
 * heaviest completed load against this one's, an unweighted hold counting as
 * zero. Only completed working sets with a time at the new heaviest load are
 * work to rebuild from: a skipped set, a lighter back-off set and a side pair
 * with a side missing (the grading adapter merges sides, and a pair is done only
 * when both are) are not, so a session with none of it starts no baseline. A
 * session that cannot be set against its target, or one from before targets
 * were captured, whose sides arrive unpaired, starts none either.
 */
function markHeavierHolds(sessions: Session[]): Session[] {
  let before: number | null = null;
  return sessions.map((session) => {
    if (
      session.mode !== "time" ||
      session.heaviest === null ||
      session.evaluation === "non-evaluable" ||
      session.evaluation === "legacy-unknown"
    )
      return session;

    const rebased = before !== null && session.heaviest - before >= LOAD_TOLERANCE;
    before = session.heaviest;
    return rebased ? { ...session, rebased } : session;
  });
}

/**
 * Where a heavier hold builds back up from: its shortest qualifying time,
 * rounded down to the step and never below one step. It grows no further than
 * the ceiling, or than the goal when the lifter set one above the ceiling.
 */
function heavierHoldBaseline(
  session: TimeSession,
  increment: number,
  ceiling: number | null,
  goal: number,
): number {
  const shortest = Math.min(...session.heavyHeld);
  const rounded = Math.max(increment, Math.floor(shortest / increment) * increment);
  return ceiling === null ? rounded : Math.min(rounded, Math.max(ceiling, goal));
}

/** Whether a logged entry counts as a session that happened. */
export function isPerformed(entry: LoggedEntry): boolean {
  return (
    entry.evaluation === "graded" ||
    entry.evaluation === "non-evaluable" ||
    entry.sets.some((set) => set.done)
  );
}

/** How many sessions in a row ended in a miss, counting back from the latest. */
export function stallCount(
  sessions: readonly Pick<Session, "ok" | "evaluation" | "rebased">[],
): number {
  let n = 0;
  for (let i = sessions.length - 1; i >= 0; i--) {
    const session = sessions[i]!;
    // A heavier hold starts a new baseline, so the misses before it are over.
    if (session.ok || session.evaluation === "non-evaluable" || session.rebased) break;
    n++;
  }
  return n;
}

/** The rep range double progression works through: bottom to top. */
function doubleRange(
  config: ExerciseConfig,
  goal: number,
): { top: number; bottom: number } {
  const top = num(config.reps) || goal || 10;
  const bottom = Math.min(num(config.repsMin) || Math.max(1, top - 2), top);
  return { top, bottom };
}

/** The reps double progression aims for when it keeps the weight. */
export function doubleHoldReps(
  config: ExerciseConfig,
  last: Pick<RepsSession, "goal" | "low">,
): number {
  const { top, bottom } = doubleRange(config, last.goal);
  return Math.min(top, Math.max(bottom, last.low + repStep(config)));
}

/**
 * The step the engine moves a target by: the plan's own, or the default for the
 * unit, the mode and the lift's body region. One place, so a rule that steps a
 * weight itself moves it exactly as far as the engine would.
 */
export function stepOf(
  config: ExerciseConfig,
  unit: Unit,
  mode: SessionMode = modeOf(config),
): number {
  const configured = num(config.increment);
  if (configured > 0) return configured;
  return mode === "time"
    ? DEFAULT_SEC_INCREMENT
    : defaultIncrement(unit, config.isUpper ?? true);
}

/**
 * The next prescription for one exercise. A field the policy has no opinion on
 * comes back undefined and the caller keeps whatever the plan said.
 */
export function nextPrescription(input: PrescriptionInput): Prescription {
  const { config, entries } = input;
  const unit: Unit = input.unit ?? "kg";
  const mode = modeOf(config);
  const policy = policyFor(config, input.cyclePolicy, mode);
  const increment = stepOf(config, unit, mode);

  if (policy === "off") return { policy, kind: "off" };

  const sessions = sessionsFor(entries, configTarget(config)).filter(
    (session) => session.mode === mode,
  );

  if (sessions.at(-1)?.evaluation === "non-evaluable") {
    return {
      policy,
      kind: "hold",
      why: [NON_EVALUABLE_WHY],
    };
  }

  /*
   * The reference policies run ahead of everything below, including the "no
   * history yet" answer: their number comes from a stored maximum rather than
   * from the last session, so they have something to prescribe on the very
   * first day — and when they do not, the reason is a missing reference, which
   * is a more useful thing to say than "nothing logged yet".
   */
  if (policy === "percentage" || policy === "tm") {
    return percentagePrescription({ policy, config, unit, increment, sessions });
  }
  if (policy === "wave") {
    return wavePrescription({ config, unit, increment, sessions });
  }

  const last = sessions[sessions.length - 1];
  if (!last) {
    return {
      policy,
      kind: "first",
      why: ["Nothing logged yet. This workout sets the baseline."],
    };
  }

  const stalls = stallCount(sessions);
  const deloadAt = DELOAD_AFTER[policy];

  if (last.mode === "time") {
    const goal = last.goal || num(config.seconds);
    const ceiling = positive(config.maxSeconds);
    /*
     * More weight than last time with work to rebuild from: the time starts
     * again from what was held at the new weight. Neither a miss nor a deload,
     * whatever the clock said against the old target.
     */
    if (last.rebased) {
      const seconds = heavierHoldBaseline(last, increment, ceiling, goal);
      return { policy, kind: "hold", seconds, why: [HEAVIER_HOLD_WHY, seconds] };
    }
    if (last.ok) {
      // At the ceiling the time stays, and a goal set above it is not lowered.
      if (ceiling !== null && goal >= ceiling) {
        return { policy, kind: "hold", seconds: goal, why: [HOLD_CEILING_WHY, goal] };
      }
      const seconds =
        ceiling === null ? goal + increment : Math.min(goal + increment, ceiling);
      return {
        policy,
        kind: "up",
        seconds,
        why: ["Held every set for the full time. Target up by {0}s.", seconds - goal],
      };
    }
    if (stalls >= deloadAt) {
      const seconds = deloadTo(last.goal || num(config.seconds), increment);
      return {
        policy,
        kind: "deload",
        seconds,
        why: [
          "Short {0} workouts in a row. Back off to {1}s and build up again.",
          stalls,
          seconds,
        ],
      };
    }
    return {
      policy,
      kind: "hold",
      /*
       * No `|| 0` here, unlike the two branches above. When neither the session
       * nor the plan states a duration this policy has no opinion, and an
       * absent field is how it says so — a 0 would travel through
       * `applyPrescription` and wipe out the duration the plan did have.
       */
      seconds: last.goal || (config.seconds ?? undefined),
      why: ["Last time came up short. Same target again."],
    };
  }

  const weight = last.weight;

  /*
   * Bodyweight work carries no external load, so there is nothing to add or
   * take away — "deload your push-ups to 2.5 kg" is not advice. Progress in
   * reps instead. This runs ahead of the individual policies because it is true
   * for all of them. The trigger is the logged weight, not a flag: a dip done
   * with a belt has a load to progress and belongs on the normal policies, and
   * a barbell lift logged at 0 has nothing to add to. `repsOnly` is the one
   * adapted exception: the plan asked for this path by name, so the weight
   * stays whatever was logged and the copy stops calling it bodyweight.
   */
  if (weight <= 0 || config.repsOnly) {
    const label = config.repsOnly ? "Fixed load" : "Bodyweight";
    const goal = last.goal || num(config.reps);
    if (!last.ok || goal <= 0) {
      return {
        policy,
        kind: "hold",
        weight,
        reps: goal || undefined,
        why: [`${label}: same target again until every set is clean.`],
      };
    }
    /*
     * A ceiling turns "+1 rep forever" into a plan. Past the top of the range
     * the reps go back to the bottom and a set is added instead, which is how
     * bodyweight work actually progresses once a set of 30 push-ups stops being
     * a strength stimulus.
     */
    const top = num(config.repsMax) > 0 ? num(config.repsMax) : 0;
    if (top > 0 && goal >= top) {
      // Back to the bottom of the range, not to its top: with the range 8-12
      // the reps that go with the extra set are eight. A plan that states no
      // bottom keeps the rep target it has.
      const bottom = Math.max(
        1,
        Math.min(num(config.repsMin) || num(config.reps) || top, top),
      );
      /*
       * The extra set this ceiling asks for may already be in the plan: the
       * cycle review adds it, and the next session still reads the clean
       * session that earned it, which used fewer sets than the plan has now.
       * Those sets are the answer, so the range starts again at the bottom for
       * them. Asking for another one would stack a second set on the first.
       * The plan's own count stays, so no `sets` is returned.
       */
      const planned = num(config.sets);
      if (last.count > 0 && planned > last.count) {
        return {
          policy,
          kind: "up",
          weight,
          reps: bottom,
          why: [BODYWEIGHT_NEW_SET_WHY, planned, bottom],
        };
      }
      const sets = Math.max(1, planned || last.count || 1) + 1;
      if (sets <= MAX_BW_SETS) {
        return {
          policy,
          kind: "up",
          weight,
          reps: bottom,
          sets,
          why: [BODYWEIGHT_ADD_SET_WHY, goal, bottom],
        };
      }
      // Out of sets worth adding: more volume is no longer the answer, load or
      // a harder variation is — and that is a decision for a person. A plan
      // that forbade load gets told about the variation only.
      return {
        policy,
        kind: "hold",
        weight,
        reps: goal,
        why: [
          config.repsOnly
            ? "{0} sets of {1} at a fixed load. Time for a harder variation."
            : "{0} sets of {1}. Time to add weight or move to a harder variation.",
          sets - 1,
          goal,
        ],
      };
    }
    const next = goal + repStep(config);
    return {
      policy,
      kind: "up",
      weight,
      reps: next,
      why: [`${label}: every rep last time, so go for {0} this time.`, next],
    };
  }

  if (policy === "volume") {
    return volumePrescription({ config, unit, increment, sessions, last });
  }

  if (policy === "double") {
    const { top, bottom } = doubleRange(config, last.goal);
    /*
     * A session can be a hit without earning load. The target a workout
     * captures is the rep count for that day — the bottom of the range on a
     * fresh weight, the hold aim after that — so `ok` only says the lifter got
     * there. Load is earned at the top of the range, in every set.
     */
    if (last.ok && last.low >= top) {
      return {
        policy,
        kind: "up",
        weight: snap(weight + increment, increment),
        reps: bottom,
        why: [
          "Top of the rep range in every set. {0} {1} more, back to {2} reps.",
          increment,
          unit,
          bottom,
        ],
      };
    }
    if (stalls >= deloadAt) {
      const deloaded = deloadTo(weight, increment);
      return {
        policy,
        kind: "deload",
        weight: deloaded,
        reps: bottom,
        why: ["Stalled {0} workouts. Deload to {1} {2}.", stalls, deloaded, unit],
      };
    }
    const aim = doubleHoldReps(config, last);
    return {
      policy,
      kind: "hold",
      weight,
      reps: aim,
      why: last.ok
        ? [REP_CLIMB_HOLD_WHY, aim]
        : ["Same weight. Aim for {0} reps this time.", aim],
    };
  }

  // linear + greyskull
  if (last.ok) {
    // Greyskull's final set is taken to failure: double the target reps there
    // and you have earned a double jump.
    const doubled =
      policy === "greyskull" && last.goal > 0 && last.amrap >= last.goal * 2;
    const step = doubled ? increment * 2 : increment;
    return {
      policy,
      kind: "up",
      weight: snap(weight + step, increment),
      why: doubled
        ? [
            "Last set hit {0} reps, twice the target, so take a double jump of {1} {2}.",
            last.amrap,
            step,
            unit,
          ]
        : ["Every rep last time. {0} {1} more.", step, unit],
    };
  }
  if (stalls >= deloadAt) {
    const deloaded = deloadTo(weight, increment);
    return {
      policy,
      kind: "deload",
      weight: deloaded,
      why:
        stalls > 1
          ? [
              "Missed reps {0} workouts running. Reset to {1} {2} and work back up.",
              stalls,
              deloaded,
              unit,
            ]
          : ["Missed reps. Reset to {0} {1} and work back up.", deloaded, unit],
    };
  }
  return {
    policy,
    kind: "hold",
    weight,
    why: [
      "Missed reps last time. Same weight again ({0} of {1} to go).",
      deloadAt - stalls,
      deloadAt,
    ],
  };
}

/** Whether a prescription named any number at all. */
function decidesAnything(prescription: Prescription): boolean {
  return (
    prescription.weight != null ||
    prescription.reps != null ||
    prescription.sets != null ||
    prescription.seconds != null
  );
}

/**
 * Apply a prescription to freshly built sets. Only the fields the policy
 * actually decided are touched, and only on sets that have not been logged yet.
 */
export function applyPrescription<T extends LoggedSet>(
  sets: readonly T[],
  prescription: Prescription | null | undefined,
): readonly T[] {
  if (!prescription || prescription.kind === "off") return sets;
  /*
   * A first session normally carries no numbers — there is no history to draw
   * one from — and then there is nothing to apply. The percentage policies are
   * the exception: their first session is a share of a stored maximum, snapped
   * to a loadable step, and that IS the target. So the test is whether the
   * prescription decided anything, not what kind it is.
   */
  if (prescription.kind === "first" && !decidesAnything(prescription)) return sets;
  const out = sets.map((set) => {
    if (set.done) return set;
    const next = { ...set };
    if (prescription.weight != null) next.weight = prescription.weight;
    if (prescription.reps != null) next.reps = prescription.reps;
    if (prescription.seconds != null) next.seconds = prescription.seconds;
    return next;
  });
  /*
   * A policy that decided on a set count gets to grow the list — bodyweight
   * progression adds a set where a barbell would have added a plate. Only ever
   * upwards, and only by copying a row that is already there: a session in
   * progress must not lose a set it has logged.
   *
   * Adapted twice. There must be a row to copy: openGym spreads the missing
   * element of an empty list and grows one out of nothing, which yields sets
   * carrying no target at all — a shape no caller here has any use for. And the
   * copy takes the prescription's numbers, not the seed's: a seed that was
   * already logged kept its own values above, and a new set inheriting last
   * time's reps would quietly undo the very target the policy just set.
   */
  const wanted = prescription.sets ?? 0;
  if (wanted > out.length && out.length > 0) {
    const seed = out[out.length - 1]!;
    const fresh: T = { ...seed, done: false };
    if (prescription.weight != null) fresh.weight = prescription.weight;
    if (prescription.reps != null) fresh.reps = prescription.reps;
    if (prescription.seconds != null) fresh.seconds = prescription.seconds;
    while (out.length < wanted) out.push({ ...fresh });
  }
  return out;
}
