import {
  setVariantFor,
  variantHasField,
  type SetVariant,
} from "@/lib/workouts/modality";
import { plannedSetsSchema, type PlannedSets } from "./planned-set-prescription";

/**
 * Whether a planned exercise's targets are ones its exercise could ever show.
 *
 * Pure, and here rather than under `src/server/` because every side of the
 * boundary asks it: activation re-checks a persisted tree, the first-cycle gate
 * validator checks a draft that has never been written, the plan editor checks
 * the row on screen, and the workout start and the plan-change routes check the
 * rows they are about to use. They all ask this one module, so the editor can
 * never save a target that activation then refuses.
 *
 * The rule itself is the set row's variant (`@/lib/workouts/modality`): a
 * target the logger has no field for is a target nobody can record.
 *
 * Numeric fields arrive as strings from Drizzle's `numeric` columns and as
 * numbers from the editor's form; the check only asks whether a value is
 * present, so either shape is accepted as it comes.
 */

export type CanonicalExercise = {
  modality: string;
  laterality: string | null;
  /** The exercise's own flag: a set of it records assistance, never a load. */
  assisted?: boolean | null | undefined;
  targetAssistedLoadKg?: string | null;
};

type Amount = string | number | null | undefined;

export type PlannedTargets = {
  plannedSets?: PlannedSets | null | undefined;
  repMin?: number | null | undefined;
  repMax?: number | null | undefined;
  targetLoadKg?: Amount;
  targetAssistedLoadKg?: Amount;
  targetRir?: number | null | undefined;
  targetRpe?: Amount;
  targetDurationSeconds?: number | null | undefined;
  targetDistanceM?: Amount;
};

/** The two shapes a planned target takes: a rep range, or a length of time. */
export type PlannedTargetKind = "reps" | "time";

/**
 * What is wrong with a planned exercise's targets.
 *
 * `message` is the technical sentence the planner gates have always produced,
 * kept word for word because it is fed back to the model on a retry. `reason`
 * is the same fact for the lifter, written to follow "Day 3, Plank: ".
 */
export type PlannedTargetProblem = { message: string; reason: string };

const present = (value: Amount | boolean): boolean =>
  value !== null && value !== undefined;

function variantOf(
  exercise: CanonicalExercise,
  targetAssistedLoadKg: Amount,
): SetVariant {
  return setVariantFor({
    ...exercise,
    targetAssistedLoadKg: present(targetAssistedLoadKg)
      ? String(targetAssistedLoadKg)
      : null,
  });
}

/** Which target kinds a variant's set row records, reps first. */
function kindsOf(variant: SetVariant): PlannedTargetKind[] {
  return [
    ...(variantHasField(variant, "reps") ? (["reps"] as const) : []),
    ...(variantHasField(variant, "duration") ? (["time"] as const) : []),
  ];
}

/**
 * The plain reason for a target of the wrong kind. A variant that records
 * neither kind never reaches here: every variant records one or the other.
 */
function wrongKindReason(variant: SetVariant, offending: PlannedTargetKind): string {
  const allowed = kindsOf(variant).filter((kind) => kind !== offending);
  const name = (kind: PlannedTargetKind) => (kind === "reps" ? "reps" : "time");
  return allowed.length === 0
    ? `this exercise cannot be planned by ${name(offending)}.`
    : `this exercise is planned by ${allowed.map(name).join(" or ")}, not ${name(offending)}.`;
}

/** Validates planned targets against the exercise they are planned for. */
export function plannedTargetProblem(
  exercise: CanonicalExercise,
  targets: PlannedTargets,
): PlannedTargetProblem | null {
  const variant = variantOf(exercise, targets.targetAssistedLoadKg);

  // A load target on an assisted exercise is carried but never used: the set
  // row asks for assistance, the plan screens and the logger leave the load
  // out, and nothing reads it. Refusing it instead would fail a plan for a
  // number nobody sees, since any writer (the seeding of a starting weight, an
  // editor save, a coach edit) can leave one behind. Only the exercise's own
  // flag earns this: a load beside a mere assisted target is still a mistake.
  const inertLoad = exercise.assisted === true && variant.kind === "assisted";

  const checks = [
    [
      inertLoad ? null : targets.targetLoadKg,
      "load",
      "targetLoadKg",
      "this exercise has no weight to plan.",
    ],
    [
      targets.targetAssistedLoadKg,
      "assistedLoad",
      "targetAssistedLoadKg",
      "this exercise takes no assistance to plan.",
    ],
    [
      targets.repMin ?? targets.repMax,
      "reps",
      "rep range",
      wrongKindReason(variant, "reps"),
    ],
    [
      targets.targetDurationSeconds,
      "duration",
      "targetDurationSeconds",
      wrongKindReason(variant, "time"),
    ],
    [
      targets.targetDistanceM,
      "distance",
      "targetDistanceM",
      "this exercise has no distance to plan.",
    ],
  ] as const;

  const individual =
    targets.plannedSets == null
      ? null
      : plannedSetsSchema.safeParse(targets.plannedSets);
  if (individual && !individual.success)
    return {
      message: "Invalid individual set targets.",
      reason: "its individual set targets cannot be read. Clear them in its settings.",
    };
  for (const set of individual?.data?.items ?? []) {
    if (set.reps !== null && !variantHasField(variant, "reps"))
      return {
        message: "Individual rep targets are not valid for this exercise.",
        reason: wrongKindReason(variant, "reps"),
      };
    if (set.durationSeconds !== null && !variantHasField(variant, "duration"))
      return {
        message: "Individual duration targets are not valid for this exercise.",
        reason: wrongKindReason(variant, "time"),
      };
  }

  for (const [value, field, label, reason] of checks) {
    if (present(value) && !variantHasField(variant, field)) {
      return {
        message: `${label} is not valid for a ${variant.kind} exercise.`,
        reason,
      };
    }
  }

  if (
    (present(targets.targetRir) || present(targets.targetRpe)) &&
    !variantHasField(variant, "effort")
  ) {
    return {
      message: `Effort is not valid for a ${variant.kind} exercise.`,
      reason: "this exercise has no effort to plan.",
    };
  }
  if (present(targets.targetRir) && present(targets.targetRpe)) {
    return {
      message: "A planned exercise cannot target both RIR and RPE.",
      reason: "it targets both reps in reserve and RPE. Keep one.",
    };
  }

  return null;
}

/** Validates persisted plan targets before activation: the technical message, or null. */
export function validatePlannedTargets(
  exercise: CanonicalExercise,
  targets: PlannedTargets,
): string | null {
  return plannedTargetProblem(exercise, targets)?.message ?? null;
}

/** The target kinds an exercise can be planned by, reps first. */
export function plannedTargetKinds(
  exercise: CanonicalExercise,
  targetAssistedLoadKg: Amount = null,
): PlannedTargetKind[] {
  return kindsOf(variantOf(exercise, targetAssistedLoadKg));
}

/** Which planned fields this exercise's set row has a place for. */
export function plannedTargetFields(
  exercise: CanonicalExercise,
  targetAssistedLoadKg: Amount = null,
): {
  reps: boolean;
  time: boolean;
  load: boolean;
  assistedLoad: boolean;
  distance: boolean;
  effort: boolean;
} {
  const variant = variantOf(exercise, targetAssistedLoadKg);
  return {
    reps: variantHasField(variant, "reps"),
    time: variantHasField(variant, "duration"),
    load: variantHasField(variant, "load"),
    assistedLoad: variantHasField(variant, "assistedLoad"),
    distance: variantHasField(variant, "distance"),
    effort: variantHasField(variant, "effort"),
  };
}

/** Whether a planned load means anything for this exercise's set row. */
export function allowsPlannedLoad(
  exercise: CanonicalExercise,
  targetAssistedLoadKg: Amount = null,
): boolean {
  return variantHasField(variantOf(exercise, targetAssistedLoadKg), "load");
}

/** The kind a row's stored targets are in, or null when they state neither. */
export function plannedTargetKindOf(
  targets: Pick<PlannedTargets, "repMin" | "repMax" | "targetDurationSeconds">,
): PlannedTargetKind | null {
  if (present(targets.repMin) || present(targets.repMax)) return "reps";
  if (present(targets.targetDurationSeconds)) return "time";
  return null;
}

const DEFAULT_REP_RANGE = { repMin: 8, repMax: 12 } as const;
const DEFAULT_HOLD_SECONDS = 45;

/** The first targets of a newly added exercise, in the kind it is planned by. */
export function defaultPlannedTargets(exercise: CanonicalExercise): {
  repMin: number | null;
  repMax: number | null;
  targetDurationSeconds: number | null;
} {
  return plannedTargetKinds(exercise)[0] === "time"
    ? { repMin: null, repMax: null, targetDurationSeconds: DEFAULT_HOLD_SECONDS }
    : { ...DEFAULT_REP_RANGE, targetDurationSeconds: null };
}

/**
 * One thing that stops a plan from starting, as data.
 *
 * Shared by the activation answer and the editor's own check, so the plan
 * screen points at a row the same way whichever of them found it. A cause with
 * no row leaves the exercise fields null; one with no day leaves both null.
 */
export type PlanProblem = {
  dayIndex: number | null;
  dayName: string | null;
  plannedExerciseId: string | null;
  exerciseName: string | null;
  /** Plain, and written to follow "Day 3, Plank: ". */
  reason: string;
};

/** `Day 3, Plank: this exercise is planned by reps, not time.` */
export function describePlanProblem(
  problem: Pick<PlanProblem, "dayIndex" | "exerciseName" | "reason">,
): string {
  const where = [
    problem.dayIndex === null ? null : `Day ${String(problem.dayIndex + 1)}`,
    problem.exerciseName,
  ].filter((part): part is string => part !== null && part !== "");
  if (where.length === 0)
    return problem.reason.charAt(0).toUpperCase() + problem.reason.slice(1);
  return `${where.join(", ")}: ${problem.reason}`;
}
