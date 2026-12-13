import type {
  ExerciseTargetSnapshot,
  TargetSet,
  TargetSource,
  PreviousPerformanceSummary,
} from "@/domain/workouts/exercise-target-snapshot";
import { plannedSetFor } from "@/domain/workouts/planned-set-prescription";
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

/** A plan's rep range with two different ends. */
export type RepRange = { min: number; max: number };

/**
 * The slot's planned rep range, for the header of an exercise swapped in
 * after the workout started: its stored target belongs to the exercise it
 * replaced, so its reps come from the plan (`withPlannedFigures`). Null for an
 * exercise that was not swapped, which says what it always has, and for a
 * range with an open end or with equal ends, which is one number.
 */
export function substituteRepRange(
  log: {
    exerciseId: string;
    targetSnapshot?: Pick<ExerciseTargetSnapshot, "exerciseId"> | null | undefined;
  },
  planned: Pick<SlotPlan, "repMin" | "repMax"> | null | undefined,
): RepRange | null {
  const snapshot = log.targetSnapshot;
  if (!snapshot || snapshot.exerciseId === log.exerciseId) return null;
  const min = planned?.repMin ?? null;
  const max = planned?.repMax ?? null;
  if (min === null || max === null || min === max) return null;
  return { min, max };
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
 * The exercise's target in one line for its header — "3 × 6",
 * "4 × 8 · 102.5 kg", "3 × 45 s". Read off the working sets captured at start,
 * counting a left/right pair once. A measurement the sets disagree on (a
 * pyramid's loads, say) is left out rather than shown for one set only, and
 * null means there is nothing all the sets share. How a set should feel is not
 * part of the line: it is rated after the set, never read off as a target.
 *
 * `repRange` is the plan's range for a swapped exercise (`substituteRepRange`).
 * When every working set's reps are the range's low end taken from the plan,
 * the line states the range itself, "3 × 8–12"; a set with reps of its own
 * keeps the line as it is. Only the words change: the sets still hold the low
 * end, which is what the reps cell starts on.
 */
export function targetLine(
  snapshot: Pick<ExerciseTargetSnapshot, "sets"> | null | undefined,
  unit: EntryUnit,
  repRange: RepRange | null = null,
): string | null {
  const working = (snapshot?.sets ?? []).filter(
    (set) => !set.isWarmup && set.side !== "right",
  );
  if (working.length === 0) return null;

  const shared = <K extends keyof TargetSet["values"]>(
    field: K,
  ): TargetSet["values"][K] | null => {
    const first = working[0]!.values[field];
    return working.every((set) => set.values[field] === first) ? first : null;
  };
  const load = (kg: number) => `${formatLoad(fromKilograms(kg, unit))} ${unit}`;

  const reps = shared("reps");
  const seconds = shared("durationSeconds");
  const metres = shared("distanceM");
  const loadKg = shared("loadKg");
  const addedKg = shared("addedLoadKg");
  const assistedKg = shared("assistedLoadKg");

  const fromRange =
    repRange !== null &&
    reps === repRange.min &&
    working.every((set) => set.sources.reps === "plan");

  const each =
    reps !== null
      ? fromRange
        ? `${String(repRange.min)}–${String(repRange.max)}`
        : String(reps)
      : seconds !== null
        ? `${seconds} s`
        : metres !== null
          ? `${metres} m`
          : null;

  const parts = [
    each === null ? null : `${working.length} × ${each}`,
    loadKg === null || loadKg === 0 ? null : load(loadKg),
    addedKg === null || addedKg === 0 || addedKg === loadKg
      ? null
      : `+${load(addedKg)}`,
    assistedKg === null ? null : `${load(assistedKg)} assistance`,
  ].filter((part): part is string => part !== null);

  return parts.length === 0 ? null : parts.join(" · ");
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
