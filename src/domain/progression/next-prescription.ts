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

import {
  DEFAULT_SEC_INCREMENT,
  DELOAD_AFTER,
  DELOAD_FACTOR,
  MAX_BW_SETS,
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

/** One finished session of a single exercise. */
export type LoggedEntry = {
  /** ISO date, for ordering and for explaining a stall. */
  date: string;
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
};

type SessionBase = { date: string; weight: number; ok: boolean };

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

const round1 = (value: number): number => Math.round(value * 10) / 10;

/** Snap to a loadable multiple of the step. */
function snap(value: number, step: number): number {
  if (!(step > 0)) return round1(value);
  return round1(Math.round(value / step) * step);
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

/** The config read as a target, for history that never recorded its own. */
function configTarget(config: ExerciseConfig): SessionTarget {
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
  const weight = Math.max(
    0,
    ...sets.filter((set) => set.done).map((set) => num(set.weight)),
  );

  if (mode === "time") {
    const goal = num(target.seconds);
    const held = sets.map((set) => (set.done ? num(set.seconds) : 0));
    return {
      date: entry.date,
      mode,
      goal,
      held,
      weight,
      best: Math.max(0, ...held),
      ok: goal > 0 && enough && held.length > 0 && held.every((h) => h >= goal),
    };
  }

  const goal = num(target.reps);
  const reps = sets.map((set) => (set.done ? num(set.reps) : 0));
  return {
    date: entry.date,
    mode,
    goal,
    reps,
    weight,
    count: reps.length,
    low: reps.length ? Math.min(...reps) : 0,
    amrap: reps.length ? reps[reps.length - 1]! : 0,
    ok: goal > 0 && enough && reps.length > 0 && reps.every((r) => r >= goal),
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
  return entries
    .filter((entry) => entry.sets.some((set) => set.done))
    .map((entry) => readSession(entry, fallback));
}

/** How many sessions in a row ended in a miss, counting back from the latest. */
export function stallCount(sessions: readonly Pick<Session, "ok">[]): number {
  let n = 0;
  for (let i = sessions.length - 1; i >= 0; i--) {
    if (sessions[i]!.ok) break;
    n++;
  }
  return n;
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
  const configured = num(config.increment);
  const increment =
    configured > 0
      ? configured
      : mode === "time"
        ? DEFAULT_SEC_INCREMENT
        : defaultIncrement(unit, config.isUpper ?? true);

  if (policy === "off") return { policy, kind: "off" };

  const sessions = sessionsFor(entries, configTarget(config)).filter(
    (session) => session.mode === mode,
  );
  const last = sessions[sessions.length - 1];
  if (!last) {
    return {
      policy,
      kind: "first",
      why: ["Nothing logged yet — this session sets the baseline."],
    };
  }

  const stalls = stallCount(sessions);
  const deloadAt = DELOAD_AFTER[policy];

  if (last.mode === "time") {
    if (last.ok) {
      const seconds = (last.goal || num(config.seconds)) + increment;
      return {
        policy,
        kind: "up",
        seconds,
        why: ["Held every set for the full time — target up by {0}s.", increment],
      };
    }
    if (stalls >= deloadAt) {
      const seconds = deloadTo(last.goal || num(config.seconds), increment);
      return {
        policy,
        kind: "deload",
        seconds,
        why: [
          "Short {0} sessions in a row — back off to {1}s and build up again.",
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
      why: ["Last time came up short — same target again."],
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
        why: [`${label} — same target again until every set is clean.`],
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
      const sets = Math.max(1, num(config.sets) || last.count || 1) + 1;
      const bottom = Math.max(1, Math.min(num(config.reps) || top, top));
      if (sets <= MAX_BW_SETS) {
        return {
          policy,
          kind: "up",
          weight,
          reps: bottom,
          sets,
          why: ["{0} reps in every set — add a set and go back to {1}.", goal, bottom],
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
            ? "{0} sets of {1} at a fixed load — time for a harder variation."
            : "{0} sets of {1} — time to add weight or move to a harder variation.",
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
      why: [`${label} — every rep last time, so go for {0} this time.`, next],
    };
  }

  if (policy === "double") {
    const top = num(config.reps) || last.goal || 10;
    const bottom = Math.min(num(config.repsMin) || Math.max(1, top - 2), top);
    if (last.ok) {
      return {
        policy,
        kind: "up",
        weight: snap(weight + increment, increment),
        reps: bottom,
        why: [
          "Top of the rep range in every set — {0} {1} more, back to {2} reps.",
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
        why: ["Stalled {0} sessions — deload to {1} {2}.", stalls, deloaded, unit],
      };
    }
    const aim = Math.min(top, Math.max(bottom, last.low + repStep(config)));
    return {
      policy,
      kind: "hold",
      weight,
      reps: aim,
      why: ["Same weight — aim for {0} reps this time.", aim],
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
            "Last set hit {0} reps — twice the target, so take a double jump of {1} {2}.",
            last.amrap,
            step,
            unit,
          ]
        : ["Every rep last time — {0} {1} more.", step, unit],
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
              "Missed reps {0} sessions running — reset to {1} {2} and work back up.",
              stalls,
              deloaded,
              unit,
            ]
          : ["Missed reps — reset to {0} {1} and work back up.", deloaded, unit],
    };
  }
  return {
    policy,
    kind: "hold",
    weight,
    why: [
      "Missed reps last time — same weight again ({0} of {1} to go).",
      deloadAt - stalls,
      deloadAt,
    ],
  };
}

/**
 * Apply a prescription to freshly built sets. Only the fields the policy
 * actually decided are touched, and only on sets that have not been logged yet.
 */
export function applyPrescription<T extends LoggedSet>(
  sets: readonly T[],
  prescription: Prescription | null | undefined,
): readonly T[] {
  if (!prescription || prescription.kind === "off" || prescription.kind === "first") {
    return sets;
  }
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
