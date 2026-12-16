import type {
  ExerciseTargetSnapshot,
  TargetSet,
  TargetSource,
  PreviousPerformanceSummary,
} from "@/domain/workouts/exercise-target-snapshot";
import {
  plannedSetFor,
  type PlannedSets,
} from "@/domain/workouts/planned-set-prescription";
import { parseNumeric } from "@/lib/numeric";
import { formatLoad, fromKilograms, type EntryUnit } from "./load-units";
import type { SnapshotTodayPlanPayload } from "./snapshot";

type PlannedExercise = SnapshotTodayPlanPayload["plannedExercises"][number];

/**
 * The measurements a captured target took from the exercise it was set for: its
 * loads, and the speed and incline that only ever come from its last session.
 */
const BORROWED_VALUES = [
  "loadKg",
  "addedLoadKg",
  "assistedLoadKg",
  "speedKmh",
  "inclinePct",
] as const satisfies readonly (keyof TargetSet["values"])[];

/**
 * The measurements of a set a target may have taken from how the exercise it
 * was set for went before: a rep count, a time or a distance it earned there.
 */
const EARNED_VALUES = [
  "reps",
  "durationSeconds",
  "distanceM",
] as const satisfies readonly (keyof TargetSet["values"])[];

/** Where a figure came from the replaced exercise's own performance. */
const EARNED_SOURCES: readonly TargetSource[] = ["previous", "progression"];

/** What the slot's plan row says about a set's reps, time and distance. */
export type SlotPlan = Pick<
  PlannedExercise,
  "repMin" | "repMax" | "targetDurationSeconds" | "targetDistanceM" | "plannedSets"
>;

/** One display copy per stored target, so a card's props keep their identity. */
const forOtherExercise = new WeakMap<ExerciseTargetSnapshot, ExerciseTargetSnapshot>();
/** The same, per plan row the copy took its reps from. */
const forOtherExerciseInSlot = new WeakMap<
  ExerciseTargetSnapshot,
  WeakMap<object, ExerciseTargetSnapshot>
>();
/** Stands in for "the slot has no plan row" as a cache key. */
const NO_PLAN_ROW = {};

/**
 * The target captured for a log's slot, as it may be shown for the exercise
 * now in that slot.
 *
 * A substitution keeps the slot and changes the exercise; the captured target
 * is left as it was stored, because History reads the difference between its
 * exercise and the log's as the record of the swap. Shown for the new
 * exercise, though, its weights, last performance and verdict would tell the
 * lifter to repeat a load on a movement they may never have done. So when the
 * target was set for another exercise this returns a copy that keeps the
 * slot's set count, rep range, time, distance and planned effort, and drops
 * every load, the last performance, the prescription and the reason. A target
 * set for the exercise in the slot (including one a swap was put back to) is
 * returned as it is.
 *
 * Given the slot's plan row (`slot.planned`, null when the slot has none), a
 * rep count, time or distance the target took from the replaced exercise's
 * own performance (its last session, or the engine's step from it) gives way
 * to the plan's figure for that set: the set's own planned reps or time, else
 * the plan's rep range read as a set's target is everywhere (its lower end),
 * the plan's time or distance, or nothing. A figure from the plan or the
 * lifter's own edit stays. Without `slot`, as History calls it, those figures
 * are kept: it has no plan row to offer instead.
 *
 * The exercise ids decide; the log's `substituted` flag is not consulted,
 * because a swap that was put back keeps it set.
 */
export function targetSnapshotForDisplay<
  T extends ExerciseTargetSnapshot | null | undefined,
>(
  log: { exerciseId: string; substituted?: boolean; targetSnapshot?: T },
  slot?: { planned: SlotPlan | null },
): T {
  const snapshot = log.targetSnapshot as T;
  if (!snapshot || snapshot.exerciseId === log.exerciseId) return snapshot;

  const stripped = withoutBorrowedValues(snapshot);
  if (slot === undefined) return stripped as T;

  const key = slot.planned ?? NO_PLAN_ROW;
  let byPlan = forOtherExerciseInSlot.get(snapshot);
  if (byPlan === undefined) {
    byPlan = new WeakMap();
    forOtherExerciseInSlot.set(snapshot, byPlan);
  }
  const known = byPlan.get(key);
  if (known) return known as T;

  const shown = withPlannedFigures(stripped, slot.planned);
  byPlan.set(key, shown);
  return shown as T;
}

/** The copy that keeps nothing measured on the other exercise but its reps. */
function withoutBorrowedValues(
  snapshot: ExerciseTargetSnapshot,
): ExerciseTargetSnapshot {
  const known = forOtherExercise.get(snapshot);
  if (known) return known;

  const {
    displayPreviousSummary: _summary,
    previousSetLookup: _lookup,
    ...rest
  } = snapshot;
  const shown: ExerciseTargetSnapshot = {
    ...rest,
    reason: null,
    previousSessionId: null,
    displayPreviousPerformance: null,
    displayPrescription: null,
    sets: snapshot.sets.map((set) => {
      const values = { ...set.values };
      const sources = { ...set.sources };
      for (const field of BORROWED_VALUES) {
        values[field] = null;
        sources[field] = "unknown";
      }
      return { ...set, values, sources };
    }),
  };
  forOtherExercise.set(snapshot, shown);
  return shown;
}

/** Reps, time and distance earned on the other exercise, replaced by the plan's. */
function withPlannedFigures(
  snapshot: ExerciseTargetSnapshot,
  planned: SlotPlan | null,
): ExerciseTargetSnapshot {
  return {
    ...snapshot,
    sets: snapshot.sets.map((set) => {
      if (!EARNED_VALUES.some((field) => EARNED_SOURCES.includes(set.sources[field]))) {
        return set;
      }
      const own = plannedSetFor(planned?.plannedSets, set.setNumber);
      const figures: Record<
        (typeof EARNED_VALUES)[number],
        [number | null | undefined, TargetSource][]
      > = {
        reps: [
          [own?.reps, "individual"],
          [planned?.repMin ?? planned?.repMax, "plan"],
        ],
        durationSeconds: [
          [own?.durationSeconds, "individual"],
          [planned?.targetDurationSeconds, "plan"],
        ],
        distanceM: [[parseNumeric(planned?.targetDistanceM), "plan"]],
      };
      const values = { ...set.values };
      const sources = { ...set.sources };
      for (const field of EARNED_VALUES) {
        if (!EARNED_SOURCES.includes(sources[field])) continue;
        const match = figures[field].find(([value]) => value != null);
        values[field] = match?.[0] ?? null;
        sources[field] = match?.[1] ?? "unknown";
      }
      return { ...set, values, sources };
    }),
  };
}

/** A plan's reps: a range, one end left open, or one number (equal ends). */
export type RepRange = { min: number | null; max: number | null };

/**
 * The plan row's reps as the plan states them, or null when it names no reps
 * or there is no plan row.
 *
 * A set whose reps came from the plan or from last time names no number of
 * its own: the plan's reps are its target (`targetLine`). That holds for an
 * exercise swapped in after the start too, whose reps come from the plan
 * (`withPlannedFigures`).
 */
export function planRepRange(
  planned: Pick<SlotPlan, "repMin" | "repMax"> | null | undefined,
): RepRange | null {
  const min = planned?.repMin ?? null;
  const max = planned?.repMax ?? null;
  if (min === null && max === null) return null;
  return { min, max };
}

/** How a target is written: a row's line, a sentence, or what a screen reader says. */
export type TargetForm = "compact" | "full" | "spoken";

/** One working set of a ladder: its reps or its time, and its own tempo. */
export type TargetStep = {
  reps: number | null;
  seconds: number | null;
  tempo?: string | null | undefined;
};

/**
 * What a target asks for, read from wherever it is stored. Loads are in the
 * unit the target is shown in: a reader converts stored kilograms first.
 */
export type Target = {
  /** Working sets, a left/right pair counted once. */
  sets?: number | null | undefined;
  /** Reps per set: one count, or the plan's range. */
  reps?: number | RepRange | null | undefined;
  seconds?: number | null | undefined;
  metres?: number | null | undefined;
  /** The working sets one by one, when they differ: a ladder. */
  steps?: readonly TargetStep[] | null | undefined;
  load?: number | null | undefined;
  addedLoad?: number | null | undefined;
  assistedLoad?: number | null | undefined;
  /** Warm-up sets before the working ones. */
  warmups?: number | null | undefined;
  /** One-sided work: every set is done on each side. */
  eachSide?: boolean | undefined;
  /** A tempo every set shares. */
  tempo?: string | null | undefined;
};

const UNIT_WORDS: Record<EntryUnit, [string, string]> = {
  kg: ["kilogram", "kilograms"],
  lb: ["pound", "pounds"],
};

function counted(count: number, one: string, many: string): string {
  return `${String(count)} ${count === 1 ? one : many}`;
}

function amountOf(reps: Target["reps"], form: TargetForm): string | null {
  if (reps == null) return null;
  if (typeof reps === "number") return String(reps);
  const { min, max } = reps;
  if (min !== null && max !== null) {
    if (min === max) return String(min);
    return form === "spoken"
      ? `${String(min)} to ${String(max)}`
      : `${String(min)}–${String(max)}`;
  }
  if (min !== null)
    return form === "compact" ? `${String(min)}+` : `${String(min)} or more`;
  if (max !== null) return `up to ${String(max)}`;
  return null;
}

function secondsOf(seconds: number, form: TargetForm): string {
  return form === "spoken"
    ? counted(seconds, "second", "seconds")
    : `${String(seconds)} s`;
}

function metresOf(metres: number, form: TargetForm): string {
  return form === "spoken" ? counted(metres, "metre", "metres") : `${String(metres)} m`;
}

function loadOf(value: number, unit: EntryUnit, form: TargetForm): string {
  if (form !== "spoken") return `${formatLoad(value)} ${unit}`;
  const [one, many] = UNIT_WORDS[unit];
  return `${formatLoad(value)} ${value === 1 ? one : many}`;
}

/** "3010", or its digits one by one for a screen reader. */
function tempoDigits(tempo: string, form: TargetForm): string {
  return form === "spoken" ? tempo.split("").join(" ") : tempo;
}

/** "15 / 12 / 10 / 10 reps", or "4 sets: 15, 12, 10 and 10 reps" in a sentence. */
function ladderOf(steps: readonly TargetStep[], form: TargetForm): string {
  const withTempo = steps.some((step) => step.tempo);
  const shared = withTempo
    ? null
    : steps.every((step) => step.reps !== null)
      ? "reps"
      : steps.every((step) => step.reps === null && step.seconds !== null)
        ? "seconds"
        : null;

  const items = steps.map((step) => {
    const value =
      step.reps !== null
        ? shared === null
          ? counted(step.reps, "rep", "reps")
          : String(step.reps)
        : step.seconds !== null
          ? shared === null
            ? secondsOf(step.seconds, form)
            : String(step.seconds)
          : "—";
    if (!step.tempo) return value;
    return form === "compact"
      ? `${value} @ ${step.tempo}`
      : `${value} at tempo ${tempoDigits(step.tempo, form)}`;
  });

  const unit =
    shared === "reps"
      ? " reps"
      : shared === "seconds"
        ? form === "spoken"
          ? " seconds"
          : " s"
        : "";
  if (form === "compact") return `${items.join(" / ")}${unit}`;
  const list =
    items.length === 1
      ? items[0]!
      : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]!}`;
  return `${counted(steps.length, "set", "sets")}: ${list}${unit}`;
}

/** The sets and the amount each one asks for: "3 × 8–12", "3 sets of 8 to 12". */
function headOf(target: Target, form: TargetForm): string | null {
  if (target.steps && target.steps.length > 0) return ladderOf(target.steps, form);

  const sets = target.sets ?? null;
  const reps = amountOf(target.reps, form);
  const amount =
    reps ??
    (target.seconds != null
      ? secondsOf(target.seconds, form)
      : target.metres != null
        ? metresOf(target.metres, form)
        : null);

  if (sets !== null && amount !== null)
    return form === "compact"
      ? `${String(sets)} × ${amount}`
      : `${counted(sets, "set", "sets")} of ${amount}`;
  if (sets !== null) return counted(sets, "set", "sets");
  if (amount === null) return null;
  return reps === null ? amount : `${amount} ${amount === "1" ? "rep" : "reps"}`;
}

/**
 * A target in words: the one writer that Plan, Today, the briefing, the
 * logger, History, Kai's previews and the review all use.
 *
 * - compact, for a row or a header: "3 × 8–12 · 60 kg · each side". The
 *   multiplication sign with spaces, an en dash for a range, the unit after a
 *   space, and no unit where there is no load.
 * - full, for a sentence: "3 sets of 8–12 at 60 kg, each side".
 * - spoken, what a screen reader says for the compact form, through an
 *   `aria-label`: "3 sets of 8 to 12 at 60 kilograms, each side".
 *
 * A ladder is written set by set ("15 / 12 / 10 / 10 reps"), and warm-ups as a
 * count after the working sets. Null when the target names nothing at all.
 */
export function formatTarget(
  target: Target,
  unit: EntryUnit,
  form: TargetForm = "compact",
): string | null {
  const head = headOf(target, form);
  const load = target.load != null && target.load !== 0 ? target.load : null;
  const added =
    target.addedLoad != null && target.addedLoad !== 0 ? target.addedLoad : null;
  const assisted = target.assistedLoad ?? null;
  const warmups =
    target.warmups != null && target.warmups > 0
      ? counted(target.warmups, "warm-up set", "warm-up sets")
      : null;
  const tempo = target.tempo ? tempoDigits(target.tempo, form) : null;

  if (form === "compact") {
    const parts = [
      head,
      load === null ? null : loadOf(load, unit, form),
      added === null ? null : `+${loadOf(added, unit, form)}`,
      assisted === null ? null : `${loadOf(assisted, unit, form)} assistance`,
      warmups,
      target.eachSide ? "each side" : null,
      tempo === null ? null : `Tempo ${tempo}`,
    ].filter((part): part is string => part !== null);
    return parts.length === 0 ? null : parts.join(" · ");
  }

  const phrases = [
    head,
    load === null
      ? null
      : head === null
        ? loadOf(load, unit, form)
        : `at ${loadOf(load, unit, form)}`,
    added === null ? null : `with ${loadOf(added, unit, form)} added`,
    assisted === null ? null : `with ${loadOf(assisted, unit, form)} assistance`,
  ].filter((part): part is string => part !== null);
  // A tempo follows what it is the tempo of, or names itself when it is alone.
  if (tempo !== null)
    phrases.push(phrases.length === 0 ? `Tempo ${tempo}` : `at tempo ${tempo}`);
  const clauses = [
    phrases.length === 0 ? null : phrases.join(" "),
    warmups === null ? null : `after ${warmups}`,
    target.eachSide ? "each side" : null,
  ].filter((part): part is string => part !== null);
  return clauses.length === 0 ? null : clauses.join(", ");
}

/** The plan-row fields a target is read from. Loads are stored kilograms. */
export type PlannedTargetRow = {
  sets?: number | null | undefined;
  repMin?: number | null | undefined;
  repMax?: number | null | undefined;
  targetLoadKg?: number | string | null | undefined;
  targetAssistedLoadKg?: number | string | null | undefined;
  targetDurationSeconds?: number | null | undefined;
  targetDistanceM?: number | string | null | undefined;
  plannedSets?: PlannedSets | null | undefined;
};

/**
 * What a plan row asks for, for `formatTarget`: its sets, its range or hold,
 * and its loads in the user's unit. Set-by-set targets that agree read as one
 * target and ones that differ as a ladder; a tempo every working set shares is
 * named once, and when every set is a warm-up the row's own line carries the
 * warm-ups' tempo. A distance is the target only when there are no reps and no
 * hold.
 */
export function plannedTarget(
  row: PlannedTargetRow,
  unit: EntryUnit,
  options: { eachSide?: boolean } = {},
): Target {
  const shown = (value: number | string | null | undefined) => {
    const kg = typeof value === "string" ? parseNumeric(value) : (value ?? null);
    return kg === null ? null : fromKilograms(kg, unit);
  };
  const loads: Target = {
    load: shown(row.targetLoadKg),
    assistedLoad: shown(row.targetAssistedLoadKg),
    eachSide: options.eachSide ?? false,
  };

  const items = row.plannedSets?.items ?? [];
  const working = items.filter((item) => item.role !== "warmup");
  const first = working[0];
  if (first !== undefined) {
    const warmups = items.length - working.length;
    const tempos = new Set(working.map((item) => item.tempo));
    const [onlyTempo] = tempos;
    const tempo = tempos.size === 1 ? (onlyTempo ?? null) : null;
    const agree = working.every(
      (item) =>
        item.reps === first.reps &&
        item.durationSeconds === first.durationSeconds &&
        item.tempo === first.tempo,
    );
    if (agree)
      return {
        ...loads,
        sets: working.length,
        reps: first.reps,
        seconds: first.reps === null ? first.durationSeconds : null,
        warmups,
        tempo,
      };
    return {
      ...loads,
      steps: working.map((item) => ({
        reps: item.reps,
        seconds: item.reps === null ? item.durationSeconds : null,
        tempo: tempo === null ? item.tempo : null,
      })),
      warmups,
      tempo,
    };
  }

  const min = row.repMin ?? null;
  const max = row.repMax ?? null;
  const counted = min !== null || max !== null;
  const timed = row.targetDurationSeconds != null && !counted;
  const distance =
    typeof row.targetDistanceM === "string"
      ? parseNumeric(row.targetDistanceM)
      : (row.targetDistanceM ?? null);
  return {
    ...loads,
    sets: row.sets ?? null,
    reps: min === null && max === null ? null : { min, max },
    seconds: timed ? row.targetDurationSeconds : null,
    metres: min === null && max === null && !timed ? distance : null,
    // A tempo belongs to counted reps.
    tempo: counted ? sharedTempo(row.plannedSets) : null,
  };
}

export function capturedTargetFor(
  snapshot: ExerciseTargetSnapshot | null | undefined,
  set: { setNumber: number; side: string },
): TargetSet | undefined {
  if (!snapshot) return undefined;
  return snapshot.sets.find(
    (target) => target.setNumber === set.setNumber && target.side === set.side,
  );
}

/**
 * The one tempo the planned working sets agree on, or null when they differ or
 * there is none: said once on the exercise. A warm-up without a tempo does not
 * hide it; with no working sets, the warm-ups' tempo is the exercise's. Plan,
 * Today, the briefing and the logger's header follow this one rule.
 */
export function sharedTempo(
  plannedSets:
    | { items: readonly { role: string; tempo?: string | null | undefined }[] }
    | null
    | undefined,
): string | null {
  const items = plannedSets?.items ?? [];
  const working = items.filter((item) => item.role !== "warmup");
  const tempos = new Set(
    (working.length > 0 ? working : items).map((item) => item.tempo),
  );
  const [only] = tempos;
  return tempos.size === 1 && only ? only : null;
}

/**
 * The exercise's target in one line for its header — "3 × 6",
 * "4 × 8 · 102.5 kg", "3 × 45 s" — read off the sets captured at start and
 * written by `formatTarget` in the form asked for. A left/right pair counts
 * once and makes the line "each side"; warm-ups are counted after the working
 * sets. A measurement the sets disagree on (a pyramid's loads, say) is left out
 * rather than shown for one set only, while reps or times that every set has
 * but that differ read as a ladder. Null means the sets name nothing. How a set
 * should feel is not part of the line: it is rated after the set, never read
 * off as a target.
 *
 * `repRange` is the plan's reps (`planRepRange`). When every working set's
 * reps came from the plan or from last time, the line states the plan's reps,
 * "3 × 8–12", as the plan does: last time's count is where the reps cell
 * starts, not a target. A set with reps of its own (the engine's step, a
 * set-by-set target) keeps its number. Only the words change: the sets still
 * hold the number the reps cell starts on.
 *
 * `tempo` is one every set shares, said with the target ("Tempo 3010", "at
 * tempo 3 0 1 0"); with no working sets it is the whole line.
 */
export function targetLine(
  snapshot: Pick<ExerciseTargetSnapshot, "sets"> | null | undefined,
  unit: EntryUnit,
  repRange: RepRange | null = null,
  form: TargetForm = "compact",
  tempo: string | null = null,
): string | null {
  const rows = snapshot?.sets ?? [];
  const eachSide = rows.some((set) => set.side === "left");
  const sets = rows.filter((set) => set.side !== "right");
  const working = sets.filter((set) => !set.isWarmup);
  if (working.length === 0) return formatTarget({ tempo }, unit, form);

  const shared = <K extends keyof TargetSet["values"]>(
    field: K,
  ): TargetSet["values"][K] | null => {
    const first = working[0]!.values[field];
    return working.every((set) => set.values[field] === first) ? first : null;
  };
  const shown = (kg: number | null) => (kg === null ? null : fromKilograms(kg, unit));

  const reps = shared("reps");
  const seconds = shared("durationSeconds");
  const loadKg = shared("loadKg");
  const addedKg = shared("addedLoadKg");

  const fromPlan =
    repRange !== null &&
    working.every(
      (set) =>
        set.values.reps !== null &&
        (set.sources.reps === "plan" || set.sources.reps === "previous"),
    );

  // Reps, or times, that every working set was given but not all the same: a
  // ladder. Last time's counts differing are a record, not a ladder.
  const ladder =
    !fromPlan &&
    working.length > 1 &&
    reps === null &&
    working.every(
      (set) =>
        set.sources.reps !== "previous" && set.sources.durationSeconds !== "previous",
    ) &&
    (working.every((set) => set.values.reps !== null) ||
      (seconds === null &&
        working.every((set) => set.values.durationSeconds !== null)));

  const metres =
    reps === null && seconds === null && !fromPlan ? shared("distanceM") : null;
  const named = fromPlan || reps !== null || seconds !== null || metres !== null;

  return formatTarget(
    {
      sets: ladder || !named ? null : working.length,
      steps: ladder
        ? working.map((set) => ({
            reps: set.values.reps,
            seconds: set.values.reps === null ? set.values.durationSeconds : null,
          }))
        : null,
      reps: fromPlan ? repRange : reps,
      seconds: reps === null && !fromPlan ? seconds : null,
      metres,
      load: shown(loadKg),
      addedLoad: addedKg === loadKg ? null : shown(addedKg),
      assistedLoad: shown(shared("assistedLoadKg")),
      warmups: sets.length - working.length,
      eachSide,
      tempo,
    },
    unit,
    form,
  );
}

/** Aggregate display explicitly names counts/ranges; lookup rows are never presented as complete history. */
export function previousSummaryCopy(
  summary: PreviousPerformanceSummary,
  unit: EntryUnit,
): string {
  const describe = (measurements: PreviousPerformanceSummary["measurements"]) => {
    const items: string[] = [];
    const names = {
      loadKg: "load",
      addedLoadKg: "added",
      assistedLoadKg: "assistance",
      bodyweightKg: "bodyweight",
      reps: "reps",
      durationSeconds: "seconds",
      distanceM: "metres",
      speedKmh: "km/h",
      inclinePct: "incline %",
    };
    // How past sets felt is stored in the summary but never printed as a range:
    // a rating is tapped after a set, not read off as a number to start from.
    for (const field of Object.keys(names) as (keyof typeof names)[]) {
      const observed = measurements[field];
      if (
        observed.observedCount === 0 ||
        observed.min === null ||
        observed.max === null
      )
        continue;
      const format = (value: number) =>
        field.endsWith("Kg")
          ? `${formatLoad(fromKilograms(value, unit))} ${unit}`
          : String(value);
      const range =
        observed.min === observed.max
          ? format(observed.min)
          : `${format(observed.min)}–${format(observed.max)}`;
      items.push(`${names[field]} ${range} (${observed.observedCount} rows)`);
    }
    return items.join("; ");
  };
  const sides = Object.entries(summary.sideCounts)
    .filter(([, count]) => count > 0)
    .map(([side, count]) => `${count} ${side}`)
    .join(", ");
  return `${summary.workingRows} working rows of ${summary.totalRows} total; aggregated${sides ? ` (${sides})` : ""}. ${(
    ["both", "left", "right"] as const
  )
    .filter((side) => summary.sideCounts[side] > 0)
    .map((side) => `${side}: ${describe(summary.sideMeasurements[side])}`)
    .join(". ")}`;
}
