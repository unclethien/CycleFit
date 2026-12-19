import { readExerciseTargetSnapshot } from "@/domain/workouts/exercise-target-snapshot";
import { fromKilograms, toKilograms } from "@/lib/workouts/load-units";
import { setVariantFor } from "@/lib/workouts/modality";

import {
  configTarget,
  nextPrescription,
  readSession,
  waveWeekShown,
  type ExerciseConfig,
  type LoggedEntry,
  type LoggedSet,
  type Prescription,
  type PrescriptionInput,
} from "./next-prescription";
import {
  HOLD_CEILING_SECONDS,
  type Policy,
  type SessionMode,
  type Unit,
} from "./policies";
import { applyFeel } from "./feel-rule";
import { inCyclePrescription } from "./in-cycle";
import { mapStrategy, needsLoadedReps } from "./strategy-map";

/**
 * CycleFit's rows → the engine's inputs.
 *
 * The engine was written against openGym's store, where one entry is one
 * exercise on one routine day. CycleFit spreads the same information across
 * `workout_sessions`, `exercise_logs` and `set_logs`, keeps every load in
 * kilograms and stores `numeric` columns as text. Everything that bridges those
 * two shapes lives here, so the engine stays a pure function of plain numbers
 * and the server layer stays a query.
 *
 * Pure and browser-safe: no Drizzle, no `server-only`. The server hands in rows;
 * a test hands in literals.
 */

/** A Postgres `numeric` however it arrives: text off the wire, or a number. */
type NumericValue = string | number | null | undefined;

/** The `exercises.modality` enum, spelled out so this module needs no schema. */
export type ExerciseModality =
  "strength" | "bodyweight" | "timed" | "distance" | "cardio" | "isometric";

/** One `set_logs` row joined to its session, as the history query returns it. */
export type HistorySetRow = {
  exerciseId: string;
  exerciseLogId?: string | undefined;
  targetSnapshot?: unknown;
  side?: "both" | "left" | "right" | undefined;
  sessionId: string;
  startedAt: string | Date;
  setNumber: number;
  isWarmup: boolean;
  completed: boolean;
  loadKg: NumericValue;
  addedLoadKg: NumericValue;
  assistedLoadKg: NumericValue;
  reps: number | null;
  durationSeconds: number | null;
  /** Pain was flagged on this exercise in this session. */
  painFlag: boolean;
  /**
   * Effort the set was rated with, on either scale. Optional because only the
   * progression and review readers need it; the stats readers share this type.
   */
  rir?: number | null | undefined;
  rpe?: number | null | undefined;
};

/** One exercise's sets from one finished session. */
export type HistorySession = {
  sessionId: string;
  /** ISO instant the session started. */
  performedAt: string;
  /** Pain was flagged on this exercise in this session. */
  painFlag: boolean;
  sets: HistorySetRow[];
};

/** The columns of a planned exercise the engine reads. */
export type PlannedTargets = {
  sets: number | null;
  repMin: number | null;
  repMax: number | null;
  targetDurationSeconds: number | null;
  progressionStrategy: string;
  /** `planned_exercises.progression_config`, unvalidated jsonb. */
  progressionConfig?: unknown;
  /**
   * `planned_exercises.training_max_kg`: the reference a percentage scheme
   * works from when the person set one. Kilograms, as the column stores it.
   */
  trainingMaxKg?: number | null | undefined;
  /**
   * The user's best stored estimated 1RM for this exercise, in kilograms, read
   * from `estimated_1rms` by the caller. The engine keeps no history of its
   * own, so a percentage policy has no way to find this for itself.
   */
  referenceMaxKg?: number | null | undefined;
};

/** What the exercise itself contributes: how it is logged and what it works. */
export type ExerciseFacts = {
  modality: ExerciseModality;
  /**
   * A set of it records assistance, never a load, so there is no weight to
   * prescribe or for the coach to set. Absent reads as not assisted.
   */
  assisted?: boolean | undefined;
  /** Slugs of the `role = 'target'` muscle groups, e.g. `back`, `legs`. */
  targetMuscleSlugs: readonly string[];
};

const num = (value: NumericValue): number => {
  if (value == null) return 0;
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};

/**
 * The external load on one set, in kilograms. A bodyweight movement logs no
 * `load_kg`; what it adds with a belt counts for it and what a machine takes
 * off counts against it, so assisted work comes out negative and the engine
 * reads it — correctly — as nothing to add or remove.
 */
export function loggedWeightKg(row: HistorySetRow): number {
  return num(row.loadKg) + num(row.addedLoadKg) - num(row.assistedLoadKg);
}

/**
 * Flat history rows → sessions per exercise, oldest first, sets in order.
 * Order is imposed here rather than trusted from the query, because the engine
 * reads "the last session" positionally.
 */
export function groupHistory(
  rows: readonly HistorySetRow[],
): Map<string, HistorySession[]> {
  const byExercise = new Map<string, Map<string, HistorySession>>();

  for (const row of rows) {
    const sessions =
      byExercise.get(row.exerciseId) ?? new Map<string, HistorySession>();
    byExercise.set(row.exerciseId, sessions);
    const session = sessions.get(row.sessionId) ?? {
      sessionId: row.sessionId,
      performedAt: instantOf(row.startedAt),
      painFlag: false,
      sets: [],
    };
    sessions.set(row.sessionId, session);
    session.painFlag ||= row.painFlag;
    session.sets.push(row);
  }

  const out = new Map<string, HistorySession[]>();
  for (const [exerciseId, sessions] of byExercise) {
    const ordered = [...sessions.values()].sort(
      (a, b) =>
        a.performedAt.localeCompare(b.performedAt) ||
        a.sessionId.localeCompare(b.sessionId),
    );
    for (const session of ordered) {
      session.sets.sort((a, b) => a.setNumber - b.setNumber);
    }
    out.set(exerciseId, ordered);
  }
  return out;
}

function instantOf(value: string | Date): string {
  return typeof value === "string" ? value : value.toISOString();
}

/**
 * One session as the engine sees it, in the user's unit.
 *
 * Warm-ups are dropped: they are never judged against the target. An unticked
 * working set stays, unticked. This adapter remains actual-only for records
 * and trends; toGradingEntry separately matches captured intention.
 */
export function toLoggedEntry(session: HistorySession, unit: Unit): LoggedEntry {
  const sets: LoggedSet[] = session.sets
    .filter((row) => !row.isWarmup && row.setNumber > 0)
    .map((row) => ({
      done: row.completed,
      weight: fromKilograms(loggedWeightKg(row), unit),
      reps: row.reps,
      seconds: row.durationSeconds,
    }));
  return { date: session.performedAt, sets };
}

/** Captured identities alone decide which actuals can satisfy intended work. */
export function toGradingEntry(session: HistorySession, unit: Unit): LoggedEntry {
  const actual = toLoggedEntry(session, unit);
  const logs = new Map<string, HistorySetRow[]>();
  for (const row of session.sets) {
    const key = row.exerciseLogId ?? "legacy";
    const rows = logs.get(key) ?? [];
    rows.push(row);
    logs.set(key, rows);
  }
  const snapshots = [...logs.values()].map((rows) =>
    readExerciseTargetSnapshot(rows[0]?.targetSnapshot),
  );
  if (session.sets.every((row) => row.targetSnapshot == null)) {
    return { ...actual, evaluation: "legacy-unknown" };
  }
  const ungraded = (): LoggedEntry => ({ ...actual, evaluation: "non-evaluable" });
  if (snapshots.some((snapshot) => snapshot === null)) return ungraded();

  const sets: LoggedSet[] = [];
  let signature: string | undefined;
  let mode: SessionMode | undefined;
  let reps: number | null = null;
  let seconds: number | null = null;
  for (const [, rows] of [...logs.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const snapshot = readExerciseTargetSnapshot(rows[0]?.targetSnapshot)!;
    if (
      snapshot.exerciseId !== rows[0]?.exerciseId ||
      snapshot.manual ||
      !snapshot.modality
    )
      return ungraded();
    const working = snapshot.sets.filter((set) => !set.isWarmup);
    if (!working.length) return ungraded();
    mode = sessionModeFor(snapshot.modality as ExerciseModality);
    if (mode === "cardio") return ungraded();
    const logical = new Map<number, typeof working>();
    for (const target of working) {
      const current = JSON.stringify([snapshot.modality, target.values]);
      if (signature !== undefined && current !== signature) return ungraded();
      signature = current;
      reps = target.values.reps;
      seconds = target.values.durationSeconds;
      if ((mode === "time" ? seconds : reps) == null) return ungraded();
      const sides = logical.get(target.setNumber) ?? [];
      sides.push(target);
      logical.set(target.setNumber, sides);
    }
    for (const targets of logical.values()) {
      const matched = targets.map((target) =>
        rows.find(
          (row) =>
            row.setNumber === target.setNumber &&
            (row.side ?? "both") === target.side &&
            !row.isWarmup,
        ),
      );
      const bilateral = targets.some((target) => target.side === "both");
      if (
        (!bilateral &&
          !(
            targets.some((target) => target.side === "left") &&
            targets.some((target) => target.side === "right")
          )) ||
        (bilateral && targets.length !== 1)
      )
        return ungraded();
      sets.push({
        done: matched.every((row) => row?.completed === true),
        weight: Math.min(
          ...matched.map((row, index) => {
            const logged = row ? fromKilograms(loggedWeightKg(row), unit) : 0;
            // A set never ticked has typed nothing, so its row holds no load.
            // The load it was asked for says whether the lift is loaded, which
            // `readSession` needs when no set at all was performed.
            if (row?.completed === true || logged > 0) return logged;
            // Only the field the row shows: a captured progression load fills
            // both `loadKg` and `addedLoadKg`, so a sum would double it. A hold
            // shows its weight as added weight, the way a bodyweight set does.
            const { loadKg, addedLoadKg, assistedLoadKg } = targets[index]!.values;
            const { kind } = setVariantFor({
              modality: snapshot.modality!,
              targetAssistedLoadKg:
                assistedLoadKg == null ? null : String(assistedLoadKg),
            });
            const asked =
              kind === "assisted"
                ? -num(assistedLoadKg)
                : kind === "bodyweight" || kind === "isometric"
                  ? num(addedLoadKg)
                  : num(loadKg);
            return fromKilograms(asked, unit);
          }),
        ),
        reps: Math.min(...matched.map((row) => row?.reps ?? 0)),
        seconds: Math.min(...matched.map((row) => row?.durationSeconds ?? 0)),
      });
    }
  }
  return {
    date: actual.date,
    evaluation: "graded",
    target: { mode, sets: sets.length, reps, seconds },
    sets,
  };
}

/** How a modality is logged, and therefore which policies can drive it. */
export function sessionModeFor(modality: ExerciseModality): SessionMode {
  switch (modality) {
    case "timed":
    case "isometric":
      return "time";
    case "distance":
    case "cardio":
      return "cardio";
    default:
      return "reps";
  }
}

/**
 * Target muscle groups where a 5 kg jump is normal rather than brutal —
 * openGym's list (upper legs, lower legs, back, hips, glutes) in CycleFit's
 * taxonomy. Back is deliberately on it: a row or a deadlift moves in fives even
 * though the region column files it under the upper body.
 *
 * The slugs are the catalog's broad muscle groups, the `target` muscle every
 * row carries (the openGym import's `MUSCLE_VOCABULARY`, the same sixteen the
 * workbook used): quadriceps, shoulders, abdominals, back, glutes, chest,
 * biceps, triceps, hip-flexors, calves, hamstrings, forearms, abductors,
 * adductors, trapezius, shins. Anything not listed here reads as upper body.
 */
export const HEAVY_TARGET_GROUPS: readonly string[] = [
  "back",
  "quadriceps",
  "hamstrings",
  "glutes",
  "calves",
  "shins",
  "hip-flexors",
  "adductors",
  "abductors",
];

/** Upper body for the purposes of the default increment: not a heavy group. */
export function isUpperBody(targetMuscleSlugs: readonly string[]): boolean {
  return !targetMuscleSlugs.some((slug) => HEAVY_TARGET_GROUPS.includes(slug));
}

/**
 * The per-exercise step from `progression_config`, in the unit the engine is
 * working in. Reads the keys PROGRESSION_ENGINE.md names — `incrementKg`,
 * `incrementLb`, `incrementSeconds` — and converts a load step given in the
 * other unit rather than ignoring it. Absent or non-positive means "use the
 * default", which is what the engine does with undefined.
 */
export function readIncrement(
  config: unknown,
  unit: Unit,
  mode: SessionMode,
): number | undefined {
  const rec = asRecord(config);
  if (mode === "time") return positive(rec.incrementSeconds);

  const own = positive(unit === "kg" ? rec.incrementKg : rec.incrementLb);
  if (own !== undefined) return own;

  const other = positive(unit === "kg" ? rec.incrementLb : rec.incrementKg);
  if (other === undefined) return undefined;
  return unit === "kg" ? toKilograms(other, "lb") : fromKilograms(other, "lb");
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function positive(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : undefined;
}

/**
 * The share of a maximum the plan asks for, from `progression_config`.
 *
 * Lives in the same jsonb as the increments because it is the same kind of
 * thing — a per-exercise knob on how a policy behaves — and because a column
 * per knob is a migration per knob. Anything outside the sane band is ignored
 * here and clamped by the engine, so a hand-edited 12 cannot become 1200 %.
 */
export function readPercentOfMax(config: unknown): number | undefined {
  return positive(asRecord(config).percentOfMax);
}

/**
 * The plan as the engine reads it.
 *
 * `reps` is the count every set must reach for the session to count as a hit.
 * Double progression works up through the range at one weight and adds load at
 * the top, so its goal is the top. Every other policy has a single target —
 * the plan editor still shows a range, so a linear 8–12 is read as "hit 8",
 * not "hit 12": reading the top would score a clean 3 × 10 as a miss and, three
 * sessions on, deload a lift that never failed.
 */
export function toExerciseConfig(
  planned: PlannedTargets,
  facts: ExerciseFacts,
  unit: Unit,
): ExerciseConfig {
  const mode = sessionModeFor(facts.modality);
  /*
   * An assisted set records assistance and no load, so a rule that takes a
   * share of a maximum has nothing to read and would state a weight the row
   * cannot show. The editor, the gates and the saves refuse the pairing; a row
   * stored before they did reads as no automatic progression.
   */
  const strategy =
    facts.assisted === true && needsLoadedReps(planned.progressionStrategy)
      ? "manual"
      : planned.progressionStrategy;
  const { policy, repsOnly } = mapStrategy(strategy);
  const climbsTheRange = policy === "double" && !repsOnly;
  return {
    mode,
    policy,
    sets: planned.sets,
    reps: climbsTheRange
      ? (planned.repMax ?? planned.repMin)
      : (planned.repMin ?? planned.repMax),
    repsMin: planned.repMin,
    repsMax: planned.repMax,
    seconds: planned.targetDurationSeconds,
    /*
     * Every isometric exercise, dead hangs included, stops growing at a minute
     * on its own. A `timed` custom exercise has no ceiling.
     */
    maxSeconds: facts.modality === "isometric" ? HOLD_CEILING_SECONDS : null,
    increment: readIncrement(planned.progressionConfig, unit, mode),
    isUpper: isUpperBody(facts.targetMuscleSlugs),
    repsOnly,
    /*
     * Kilograms both, and left in kilograms: the engine converts on read
     * because it is the one place that knows which unit it is prescribing in,
     * and converting here would mean two modules rounding the same number.
     */
    trainingMaxKg: planned.trainingMaxKg ?? null,
    referenceMaxKg: planned.referenceMaxKg ?? null,
    percentOfMax: readPercentOfMax(planned.progressionConfig) ?? null,
  };
}

/**
 * What a session's workout froze for this exercise about the wave: the week it
 * was shown, 1 to 4, or null when its target carries none (a legacy session,
 * another rule's reason, a pain hold, a weight somebody chose), and the policy
 * the frozen target was under, or null when the session froze no target. The
 * first log of the exercise speaks for it, as everywhere else a session's
 * snapshot is read, except that a later log naming a week is taken over a
 * first that names none.
 */
function frozenWave(session: HistorySession): {
  week: number | null;
  policy: string | null;
} {
  const seen = new Set<string>();
  let policy: string | null = null;
  for (const row of session.sets) {
    const key = row.exerciseLogId ?? "legacy";
    if (seen.has(key)) continue;
    seen.add(key);
    const shown = readExerciseTargetSnapshot(row.targetSnapshot)?.displayPrescription;
    if (!shown) continue;
    policy ??= shown.policy;
    const week = waveWeekShown(shown);
    if (week !== null) return { week, policy: shown.policy };
  }
  return { week: null, policy };
}

/**
 * How many sessions of the wave have gone well, which is what puts the next one
 * on its week: the engine reads it modulo four.
 *
 * A session goes well when it met the target it captured and pain was not
 * flagged on it. A miss, a session whose target could not be graded, one with
 * nothing ticked off and a session pain cut short all leave the week where it
 * was, so the next one repeats it. Pain is left out for the reason `prescribe`
 * leaves it out of the hold: a painful session is neither a miss nor a hit.
 *
 * The sessions in hand are only the latest few, so counting them alone would
 * stop the week moving once an exercise has more of them than the window, and a
 * caller that sees one cycle would restart the wave every cycle. Each workout
 * froze the week it showed into its target, and the newest session that did is
 * an anchor: its week, less the one it was shown for, plus the sessions that went
 * well from it on. With no such session the count starts from zero.
 *
 * Another rule's sessions are not the wave's. Scanning back from the newest, a
 * session frozen under a policy other than `wave` ends the scan: it and
 * everything before it count for nothing, so a wave started after seven linear
 * hits begins on week one. A pain hold, a weight somebody chose and a target
 * that could not be graded all keep the `wave` policy and so do not end it.
 * Sessions with no frozen target at all (those from before it existed) are
 * counted as a legacy history is: they count when they went well, back to the
 * newest anchor or, with none, to the start of the sessions in hand.
 */
function waveSessionIndex(
  sessions: readonly HistorySession[],
  config: ExerciseConfig,
  unit: Unit,
): number {
  const performed = sessions.filter(isPerformedSession);
  const target = configTarget(config);
  const wentWell = (session: HistorySession): boolean =>
    !session.painFlag && readSession(toGradingEntry(session, unit), target).ok;

  let counted = 0;
  for (let i = performed.length - 1; i >= 0; i--) {
    const frozen = frozenWave(performed[i]!);
    if (frozen.week !== null)
      return frozen.week - 1 + performed.slice(i).filter(wentWell).length;
    if (frozen.policy !== null && frozen.policy !== "wave") {
      counted = i + 1;
      break;
    }
  }
  return performed.slice(counted).filter(wentWell).length;
}

/** A session with nothing ticked off never happened as far as a policy is concerned. */
const isPerformedSession = (session: HistorySession): boolean =>
  session.sets.some((row) => !row.isWarmup && row.completed);

/** Everything `nextPrescription` needs for one planned exercise. */
export function toPrescriptionInput(input: {
  planned: PlannedTargets;
  facts: ExerciseFacts;
  /** This exercise's finished sessions, oldest first. */
  sessions: readonly HistorySession[];
  unit: Unit;
  cyclePolicy?: Policy | null | undefined;
}): PrescriptionInput {
  const config = toExerciseConfig(input.planned, input.facts, input.unit);
  /*
   * Only a wave reads this, and it is stated from the sessions being handed in
   * so the pain rule below, which hands in one session fewer, counts that
   * session's week out too.
   */
  const waving = (config.policy ?? input.cyclePolicy) === "wave";

  return {
    config: {
      ...config,
      ...(waving
        ? { sessionIndex: waveSessionIndex(input.sessions, config, input.unit) }
        : {}),
    },
    entries: input.sessions.map((session) => toGradingEntry(session, input.unit)),
    unit: input.unit,
    cyclePolicy: input.cyclePolicy,
  };
}

/**
 * Said in place of the engine's own reason when pain last time holds a target.
 * No numbers and no "weight", so it reads right for a loaded lift, a reps-only
 * set and a timed hold alike. Workouts started before this wording froze an
 * older one ("Pain was flagged last time — same target, nothing added until it
 * is clear." or "Pain was flagged last time, so nothing is added. Keep it the
 * same, or go easier if it still hurts."); a snapshot renders whatever template
 * it carries, so they still read fine, and the checks that match this text only
 * see live prescriptions.
 */
export const PAIN_HOLD_WHY =
  "Pain was flagged last time, so the target is held, not raised. Keep it, or go easier if it still hurts.";

/**
 * What a hold at a weight the lifter or Kai chose says in place of the engine's
 * reason. Frozen into the workout's target snapshot as the first line of its
 * displayed prescription, which is how a finished or open workout tells that its
 * target was chosen and not computed.
 */
export const OWN_TARGET_WHY = "Your own target";
export const COACH_TARGET_WHY = "Kai set this at your request";

/** The prescription is the hold pain puts on a target. */
export const isPainHold = (prescription: Pick<Prescription, "why">): boolean =>
  prescription.why?.[0] === PAIN_HOLD_WHY;

/**
 * Whether a weight the lifter or Kai chose stands in place of a pain hold.
 *
 * The hold never rises above what was shown, and a lower choice is no reason to
 * raise it, so the lower of the two is the target. With no held weight to
 * compare against, the choice is the only number there is. Both are in the same
 * unit.
 */
export function chosenWeightBeatsPainHold(
  held: number | undefined,
  chosen: number,
): boolean {
  return held === undefined || chosen < held;
}

/**
 * What the lifter was shown for this exercise in a finished session, as frozen
 * into the session's target snapshots, in `unit`. The smallest figure wins when
 * a session logged the exercise more than once. Absent for a session that
 * predates the snapshot, and for a prescription that carried no such number.
 */
function shownIn(
  session: HistorySession,
  unit: Unit,
): { weight?: number; seconds?: number } {
  const weights: number[] = [];
  const seconds: number[] = [];
  const seen = new Set<string>();
  for (const row of session.sets) {
    const key = row.exerciseLogId ?? "legacy";
    if (seen.has(key)) continue;
    seen.add(key);
    const shown = readExerciseTargetSnapshot(row.targetSnapshot)?.displayPrescription;
    if (!shown) continue;
    if (shown.weight !== null && shown.weight > 0) {
      weights.push(
        shown.unit === unit
          ? shown.weight
          : fromKilograms(toKilograms(shown.weight, shown.unit), unit),
      );
    }
    if (shown.seconds !== null && shown.seconds > 0) seconds.push(shown.seconds);
  }
  return {
    ...(weights.length > 0 ? { weight: Math.min(...weights) } : {}),
    ...(seconds.length > 0 ? { seconds: Math.min(...seconds) } : {}),
  };
}

/**
 * The next prescription, with the one rule the engine does not know
 * (PRODUCT_SPEC §17: pain blocks progression).
 *
 * A session with pain flagged is not a miss, because a miss counts toward a
 * deload and deloading someone for hurting is still doing arithmetic on their
 * pain. It is not a hit either. It is left out: the target is the prescription
 * this function gave before that session, which is the one the lifter was shown,
 * effort rule included, held, and said so. It asks itself, so a run of painful
 * sessions peels back one at a time to the last target that was not set by
 * pain.
 *
 * That recomputation can drift from what was on screen (a changed increment, a
 * higher estimated max), so a weight or a hold time the painful session froze
 * into its target snapshot is the hold: never above what was shown, and never
 * lowered below it either. Nothing else is lowered for pain; the lifter can type
 * any weight they like. Reps are not frozen this way, and a session with nothing
 * frozen keeps the recomputation. With nothing before it and nothing frozen the
 * hold names no numbers, and the prefill falls back to what was lifted.
 *
 * With no pain, how the last workout felt can still hold or lower an "up"
 * (`applyFeel`).
 */
export function prescribe(
  input: Parameters<typeof toPrescriptionInput>[0],
): Prescription {
  const last = input.sessions[input.sessions.length - 1];
  if (!last?.painFlag) {
    const prescriptionInput = toPrescriptionInput(input);
    return applyFeel(
      nextPrescription(prescriptionInput),
      prescriptionInput,
      input.sessions,
    );
  }

  const before = prescribe({ ...input, sessions: input.sessions.slice(0, -1) });
  if (before.kind === "off") return before;
  const shown = shownIn(last, input.unit);
  /*
   * What the lifter was shown before the painful session is what a workout
   * showed, so it goes through `inCyclePrescription` first: a clean session that
   * earned another set was shown a hold at its reps, and the engine's own
   * answer (an extra set, back at the bottom of the range) would otherwise be
   * spread into the hold and lower the reps the lifter was shown.
   */
  return {
    ...inCyclePrescription(before),
    ...(shown.weight !== undefined ? { weight: shown.weight } : {}),
    ...(shown.seconds !== undefined ? { seconds: shown.seconds } : {}),
    kind: "hold",
    why: [PAIN_HOLD_WHY],
  };
}
