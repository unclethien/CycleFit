import type { HistorySession } from "@/domain/progression/from-cyclefit";
import {
  chosenWeightBeatsPainHold,
  isPainHold,
  prescribe,
  type ExerciseFacts,
} from "@/domain/progression/from-cyclefit";
import type { Prescription } from "@/domain/progression/next-prescription";
import type { Unit } from "@/domain/progression/policies";
import {
  needsManualSetProgression,
  readPlannedSets,
} from "@/domain/workouts/planned-set-prescription";
import { parseNumeric } from "@/lib/numeric";

/**
 * What a model may be allowed to change about a planned exercise, decided
 * without the model (plan: "Deterministic edit permissions").
 *
 * A target change exists only as a complete bundle the server computed —
 * either the targets as they stand, or exactly what the progression engine
 * prescribes from the log — and each bundle is named by an id that binds it to
 * the owner, cycle, revision, day, exercise, unit, profile and the evidence it
 * was derived from. The model returns an id. It cannot return a weight, choose
 * a rep count, or pair an increase with a rep cut the engine never proposed.
 *
 * Pure: the server assembles the inputs and passes the hash it trusts. Every
 * rule here is an existing one — the engine's prescription, its pain hold, the
 * planner's restrictions, the manual-set-sequence guard. Nothing adds a
 * physiological threshold of its own.
 */

export const EDIT_PERMISSION_POLICY_VERSION = "edit-permissions-v1";

/** The whole target, or nothing: a bundle is applied as one. */
export type TargetBundle = {
  sets: number | null;
  repMin: number | null;
  repMax: number | null;
  /** In the user's unit. */
  targetLoad: number | null;
  targetDurationSeconds: number | null;
};

export type TargetOptionMode = "keep" | "prescribed";

export type TargetOption = {
  optionId: string;
  mode: TargetOptionMode;
  plannedExerciseId: string;
  exerciseId: string;
  dayOffset: number;
  unit: Unit;
  bundle: TargetBundle;
  /** The engine's own account of a prescribed option; null for `keep`. */
  prescription: Pick<Prescription, "policy" | "kind" | "why"> | null;
  /**
   * Owner, exercise and the completed working-set history the prescription
   * was derived from. Applying a prescribed option consumes this key; the same
   * evidence cannot raise the same exercise twice.
   */
  evidenceFingerprint: string;
  summary: string;
};

export type EditPlannedExercise = {
  id: string;
  exerciseId: string;
  exerciseName: string;
  sets: number | null;
  repMin: number | null;
  repMax: number | null;
  /** In the user's unit already. */
  targetLoad: number | null;
  /**
   * The load is one the lifter or Kai chose (`target_load_source` of `user` or
   * `coach`), not one the engine seeded. Under a pain hold a chosen load below
   * the engine's stays, since the hold never raises a target.
   */
  targetLoadChosen?: boolean | undefined;
  targetDurationSeconds: number | null;
  progressionStrategy: string;
  progressionConfig: unknown;
  plannedSets: unknown;
  /**
   * The two references a percentage rule reads, in KILOGRAMS — the plan's own
   * `training_max_kg` and the best estimate stored for the exercise. A
   * training max is editable exactly like a load: it moves the whole bundle
   * the engine derives from it, and nothing else about the row.
   *
   * Optional so a caller that has not read them keeps compiling; the engine
   * then answers "no reference recorded", which is the honest refusal rather
   * than an invented percentage.
   */
  trainingMaxKg?: number | null | undefined;
  referenceMaxKg?: number | null | undefined;
};

export type EditPermissionInput = {
  ownerId: string;
  cycleId: string;
  baseRevision: number;
  dayOffset: number;
  /** The day's date and today's, both as local `YYYY-MM-DD`. */
  dayDate: string;
  today: string;
  dayStarted: boolean;
  planned: EditPlannedExercise;
  facts: ExerciseFacts | null;
  /** Finished sessions for this exercise, oldest first. */
  sessions: readonly HistorySession[];
  unit: Unit;
  /** The exercise or its pattern is under an active restriction. */
  restricted: boolean;
  /** Fingerprint of the profile fields the planner reads, so a change stales options. */
  profileHash: string;
  hash: (value: unknown) => string;
};

export type EditRefusal =
  "past_day" | "started_day" | "restricted" | "unknown_exercise";

export type EditPermission =
  | {
      ok: true;
      options: TargetOption[];
      /** Why no prescribed option is on offer, when only `keep` is. */
      missingEvidence: string | null;
    }
  | { ok: false; reason: EditRefusal; explanation: string };

const REFUSALS: Record<EditRefusal, string> = {
  past_day:
    "Only workouts later than today can be edited; earlier days stay as they were.",
  started_day:
    "A workout that has been started keeps its plan. A later untouched day can be edited instead.",
  restricted:
    "This exercise is under an active restriction, so it cannot be changed here; a substitution or a new plan is the way forward.",
  unknown_exercise:
    "This exercise is missing from the catalog, so nothing can be computed for it.",
};

export function editPermissionsFor(input: EditPermissionInput): EditPermission {
  if (input.dayDate <= input.today) return refuse("past_day");
  if (input.dayStarted) return refuse("started_day");
  if (input.restricted) return refuse("restricted");
  if (input.facts === null) return refuse("unknown_exercise");

  const current: TargetBundle = {
    sets: input.planned.sets,
    repMin: input.planned.repMin,
    repMax: input.planned.repMax,
    targetLoad: input.planned.targetLoad,
    targetDurationSeconds: input.planned.targetDurationSeconds,
  };
  const evidence = evidenceFingerprintFor(input);
  const options: TargetOption[] = [
    option(input, "keep", current, null, evidence, "keep current targets"),
  ];

  const prescribed = prescribedBundle(input, current);
  if (!prescribed.ok)
    return { ok: true, options, missingEvidence: prescribed.explanation };

  options.push(
    option(
      input,
      "prescribed",
      prescribed.bundle,
      prescribed.prescription,
      evidence,
      prescribed.summary,
    ),
  );
  return { ok: true, options, missingEvidence: null };
}

/**
 * The engine's next target as a bundle, or the reason there is none.
 *
 * Every refusal is an existing rule: no completed working set to read, a
 * strategy the engine does not drive, a first session (no invented load), a
 * per-set sequence the engine cannot progress, or a prescription that says
 * nothing new. The engine's pain hold arrives as `hold` and is kept as such —
 * a hold is not an increase — and a load the lifter or Kai chose that is lower
 * than the hold's weight stays, so the option never raises it.
 */
function prescribedBundle(
  input: EditPermissionInput,
  current: TargetBundle,
):
  | {
      ok: true;
      bundle: TargetBundle;
      prescription: TargetOption["prescription"];
      summary: string;
    }
  | { ok: false; explanation: string } {
  const planned = input.planned;
  const setTargets = readPlannedSets(planned.plannedSets);
  if (needsManualSetProgression(setTargets)) {
    return {
      ok: false,
      explanation:
        "This exercise has its own target for each set, which the app does not raise on its own; targets are edited by hand.",
    };
  }
  const uniform = setTargets?.items[0];

  const qualifying = input.sessions.filter((session) =>
    session.sets.some((row) => !row.isWarmup && row.completed),
  );
  if (qualifying.length === 0) {
    return {
      ok: false,
      explanation:
        "No completed working set is recorded for this exercise yet, so there is no evidence to progress from.",
    };
  }

  const prescription = prescribe({
    planned: {
      sets: planned.sets,
      repMin: uniform?.reps ?? planned.repMin,
      repMax: uniform?.reps ?? planned.repMax,
      targetDurationSeconds: uniform?.durationSeconds ?? planned.targetDurationSeconds,
      progressionStrategy: planned.progressionStrategy,
      progressionConfig: planned.progressionConfig,
      trainingMaxKg: planned.trainingMaxKg ?? null,
      referenceMaxKg: planned.referenceMaxKg ?? null,
    },
    facts: input.facts as ExerciseFacts,
    sessions: input.sessions,
    unit: input.unit,
  });

  if (prescription.policy === "off" || prescription.kind === "off") {
    return {
      ok: false,
      explanation:
        "Progression is off for this exercise, so the app computes no next target.",
    };
  }
  /*
   * A first session normally has no load to offer — the opening weight is the
   * user's to choose. A percentage rule is the exception: its number comes
   * from a recorded maximum rather than from the session that has not happened
   * yet, so when one carries a weight it is evidence like any other. Without a
   * reference it carries none, and the refusal below is the right answer.
   */
  if (prescription.kind === "first" && prescription.weight === undefined) {
    return {
      ok: false,
      explanation:
        "The app has no weight to give before the first workout; the first working weight is the user's to choose.",
    };
  }

  const keepsChosenLoad =
    isPainHold(prescription) &&
    planned.targetLoadChosen === true &&
    current.targetLoad !== null &&
    chosenWeightBeatsPainHold(prescription.weight, current.targetLoad);
  const bundle: TargetBundle = {
    sets: prescription.sets ?? current.sets,
    repMin: prescription.reps ?? current.repMin,
    repMax: prescription.reps ?? current.repMax,
    targetLoad: keepsChosenLoad
      ? current.targetLoad
      : (prescription.weight ?? current.targetLoad),
    targetDurationSeconds: prescription.seconds ?? current.targetDurationSeconds,
  };
  if (sameBundle(bundle, current)) {
    return {
      ok: false,
      explanation:
        "The current targets already match what the app would set; there is nothing to change.",
    };
  }

  return {
    ok: true,
    bundle,
    prescription: {
      policy: prescription.policy,
      kind: prescription.kind,
      ...(prescription.why ? { why: prescription.why } : {}),
    },
    summary: describe(bundle, input.unit),
  };
}

function option(
  input: EditPermissionInput,
  mode: TargetOptionMode,
  bundle: TargetBundle,
  prescription: TargetOption["prescription"],
  evidenceFingerprint: string,
  summary: string,
): TargetOption {
  const optionId = input.hash({
    policyVersion: EDIT_PERMISSION_POLICY_VERSION,
    ownerId: input.ownerId,
    cycleId: input.cycleId,
    baseRevision: input.baseRevision,
    dayOffset: input.dayOffset,
    plannedExerciseId: input.planned.id,
    exerciseId: input.planned.exerciseId,
    unit: input.unit,
    profileHash: input.profileHash,
    mode,
    bundle,
    prescription: prescription
      ? { policy: prescription.policy, kind: prescription.kind }
      : null,
    evidenceFingerprint,
  });
  return {
    optionId,
    mode,
    plannedExerciseId: input.planned.id,
    exerciseId: input.planned.exerciseId,
    dayOffset: input.dayOffset,
    unit: input.unit,
    bundle,
    prescription,
    evidenceFingerprint,
    summary: mode === "keep" ? `${summary}: ${describe(bundle, input.unit)}` : summary,
  };
}

/** Owner, exercise and every completed working set the engine could have read. */
export function evidenceFingerprintFor(
  input: Pick<EditPermissionInput, "ownerId" | "sessions" | "hash"> & {
    planned: Pick<EditPlannedExercise, "exerciseId">;
  },
): string {
  return input.hash({
    ownerId: input.ownerId,
    exerciseId: input.planned.exerciseId,
    sessions: input.sessions.map((session) => ({
      performedAt: session.performedAt,
      painFlag: session.painFlag,
      sets: session.sets
        .filter((row) => !row.isWarmup)
        .map((row) => ({
          completed: row.completed,
          loadKg: parseNumeric(row.loadKg),
          addedLoadKg: parseNumeric(row.addedLoadKg),
          assistedLoadKg: parseNumeric(row.assistedLoadKg),
          reps: row.reps,
          seconds: row.durationSeconds,
        })),
    })),
  });
}

export function sameBundle(a: TargetBundle, b: TargetBundle): boolean {
  return (
    a.sets === b.sets &&
    a.repMin === b.repMin &&
    a.repMax === b.repMax &&
    a.targetLoad === b.targetLoad &&
    a.targetDurationSeconds === b.targetDurationSeconds
  );
}

/**
 * The targets an action moves, with null on every one it leaves alone.
 *
 * An action's bundle is the whole row as it would read afterwards, so a target
 * that equals the action's own `current` is not something it hands out, only
 * something it did not touch. The distinction matters because a review writes
 * one action per exercise, from the exercise's first day, while the plan holds a
 * row per day, and the fill is free to give one exercise different set counts on
 * different days: reading Monday's three sets as the number every day must carry
 * would rewrite Thursday's four. A target left alone is held at the row's own
 * value instead.
 *
 * Without a readable `current` nothing can be said to be left alone, so the
 * whole bundle counts as moved. Null when nothing moves.
 */
export function movedTargets(
  proposed: TargetBundle | null,
  current: TargetBundle | null,
): TargetBundle | null {
  if (proposed === null) return null;
  if (current === null) return proposed;

  const moved: TargetBundle = {
    sets: proposed.sets === current.sets ? null : proposed.sets,
    repMin: proposed.repMin === current.repMin ? null : proposed.repMin,
    repMax: proposed.repMax === current.repMax ? null : proposed.repMax,
    targetLoad: proposed.targetLoad === current.targetLoad ? null : proposed.targetLoad,
    targetDurationSeconds:
      proposed.targetDurationSeconds === current.targetDurationSeconds
        ? null
        : proposed.targetDurationSeconds,
  };

  return Object.values(moved).every((value) => value === null) ? null : moved;
}

export function describe(bundle: TargetBundle, unit: Unit): string {
  const parts: string[] = [];
  if (bundle.sets !== null) parts.push(`${String(bundle.sets)} sets`);
  if (bundle.repMin !== null || bundle.repMax !== null) {
    const min = bundle.repMin ?? bundle.repMax;
    const max = bundle.repMax ?? bundle.repMin;
    parts.push(
      min === max ? `${String(min)} reps` : `${String(min)}–${String(max)} reps`,
    );
  }
  if (bundle.targetDurationSeconds !== null)
    parts.push(`${String(bundle.targetDurationSeconds)} s`);
  if (bundle.targetLoad !== null) parts.push(`at ${String(bundle.targetLoad)} ${unit}`);
  return parts.length === 0 ? "no targets set" : parts.join(", ");
}

function refuse(reason: EditRefusal): EditPermission {
  return { ok: false, reason, explanation: REFUSALS[reason] };
}
