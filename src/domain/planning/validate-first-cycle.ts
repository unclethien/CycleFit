import {
  CYCLE_DAY_COUNT,
  cyclePlanSchema,
  type CyclePlan,
} from "@/lib/cycles/plan-input";
import { validatePlannedTargets } from "@/domain/workouts/planned-targets";

import type { PlanCandidate, PlanDraftPayload, PlannerProfile } from "./contract";
import { estimateDayMinutes } from "./estimate-duration";

/**
 * The gate wall between a generated draft and a plan the app will store
 * (docs/AI_SAFETY.md, step three of the safety chain).
 *
 * Every check here is one the model is not trusted to have made. It runs
 * against a draft that has already parsed — the Zod schema proved the JSON is
 * shaped like a plan; this proves the plan is one THIS user may be given.
 *
 * Gates 6 and 10-13 are not checked for a first cycle and their absence is
 * deliberate rather than an oversight: 6 and 10-12 are about progression
 * against history and about the engine's allowed actions, and cycle one has
 * neither — `allowedActionId` is null throughout. 13 is the inspiration-source
 * rule, which needs a source. 14 is structural: nothing is written until a
 * person approves the draft, which is the route's job, not this function's.
 *
 * Every failing gate is reported, not just the first. A draft that violates
 * three rules should come back with three reasons, because the caller's next
 * move is either to re-prompt or to show the user why generation failed, and
 * both are worse with one reason at a time.
 */

/** The gates this function actually enforces, in the numbering AI_SAFETY.md uses. */
export type GateId = 1 | 2 | 3 | 4 | 5 | 7 | 8 | 9;

export type GateError = {
  gate: GateId;
  /** Where in the draft, e.g. `days[3].exercises[1].exerciseId`. */
  path: string;
  message: string;
};

export type FirstCycleContext = {
  /** ISO local date of day offset 0. */
  startsOn: string;
  profile: PlannerProfile;
  /** The pool the draft was generated from, by exercise id. */
  candidatesById: ReadonlyMap<string, PlanCandidate>;
  userEquipmentSlugs: ReadonlySet<string>;
  restrictedPatternSlugs: ReadonlySet<string>;
  restrictedExerciseIds: ReadonlySet<string>;
  /**
   * Mints the client-side ids `CyclePlan` requires. Injected so a test can make
   * the conversion deterministic; production passes `uuidv7`.
   */
  newId: () => string;
};

export type FirstCycleResult =
  | { ok: true; plan: CyclePlan; warnings: string[] }
  | { ok: false; errors: GateError[] };

/** The weekday (0 = Sunday) that a day offset falls on. */
export function weekdayForOffset(startsOn: string, dayOffset: number): number {
  const date = new Date(`${startsOn}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + dayOffset);
  return date.getUTCDay();
}

/**
 * The draft as a `CyclePlan`, ready for `cyclePlanSchema`.
 *
 * A first cycle never carries load: no history means no basis for a number, and
 * a made-up 60 kg is exactly the kind of confident fabrication the safety chain
 * exists to stop. The logger asks for the weight on the first set instead.
 */
export function toCyclePlan(
  draft: PlanDraftPayload,
  context: Pick<FirstCycleContext, "startsOn" | "newId">,
): unknown {
  return {
    startsOn: context.startsOn,
    goal: draft.cycleTitle,
    days: draft.days.map((day) => ({
      dayOffset: day.dayOffset,
      name: day.name,
      isRest: day.isRest,
      estimatedMinutes: day.isRest ? null : estimateDayMinutes(day),
      groups: [],
      exercises: day.exercises.map((exercise) => ({
        id: context.newId(),
        exerciseId: exercise.exerciseId,
        groupId: null,
        sets: exercise.sets,
        repMin: exercise.repMin,
        repMax: exercise.repMax,
        targetLoadKg: null,
        targetAssistedLoadKg: null,
        targetRir: exercise.targetRir,
        targetRpe: exercise.targetRpe,
        targetDurationSeconds: exercise.targetDurationSeconds,
        targetDistanceM: null,
        restSeconds: exercise.restSeconds,
        progressionStrategy: exercise.progressionStrategy,
        sourceType: exercise.sourceType,
        note: exercise.explanation,
      })),
    })),
  };
}

export function validateFirstCycle(
  draft: PlanDraftPayload,
  context: FirstCycleContext,
): FirstCycleResult {
  const errors: GateError[] = [];
  const fail = (gate: GateId, path: string, message: string) => {
    errors.push({ gate, path, message });
  };

  checkShape(draft, fail);
  checkSchedule(draft, context, fail);
  checkExercises(draft, context, fail);
  checkBudget(draft, context, fail);

  // Gate 8 last, because it is the one that needs the converted tree, and its
  // bounds checks read better after the semantic gates have had their say.
  const parsed = cyclePlanSchema.safeParse(toCyclePlan(draft, context));

  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      fail(8, issue.path.join("."), issue.message);
    }
    return { ok: false, errors };
  }

  if (errors.length > 0) return { ok: false, errors };

  return { ok: true, plan: parsed.data, warnings: draft.warnings };
}

type Fail = (gate: GateId, path: string, message: string) => void;

/** Gate 1: exactly fourteen distinct offsets, 0-13. */
function checkShape(draft: PlanDraftPayload, fail: Fail): void {
  if (draft.days.length !== CYCLE_DAY_COUNT) {
    fail(
      1,
      "days",
      `A cycle is ${String(CYCLE_DAY_COUNT)} days; this one has ${String(draft.days.length)}.`,
    );
    return;
  }

  const offsets = new Set(draft.days.map((day) => day.dayOffset));
  if (offsets.size !== CYCLE_DAY_COUNT) {
    fail(1, "days", "Two days share a day offset.");
  }

  for (const [index, day] of draft.days.entries()) {
    if (day.dayOffset < 0 || day.dayOffset >= CYCLE_DAY_COUNT) {
      fail(
        1,
        `days[${String(index)}].dayOffset`,
        `Day offset ${String(day.dayOffset)} is outside the cycle.`,
      );
    }
  }
}

/** Gate 2: no training on a weekday the user did not offer. */
function checkSchedule(
  draft: PlanDraftPayload,
  context: FirstCycleContext,
  fail: Fail,
): void {
  const available = new Set(context.profile.availableDays);

  for (const [index, day] of draft.days.entries()) {
    if (day.isRest) continue;

    const weekday = weekdayForOffset(context.startsOn, day.dayOffset);
    if (!available.has(weekday)) {
      fail(
        2,
        `days[${String(index)}].isRest`,
        `Day ${String(day.dayOffset)} falls on a weekday the user did not offer.`,
      );
    }
  }
}

/** Gates 3, 4, 5 and 7, all of which are questions about one exercise. */
function checkExercises(
  draft: PlanDraftPayload,
  context: FirstCycleContext,
  fail: Fail,
): void {
  for (const [dayIndex, day] of draft.days.entries()) {
    for (const [index, exercise] of day.exercises.entries()) {
      const path = `days[${String(dayIndex)}].exercises[${String(index)}]`;
      const candidate = context.candidatesById.get(exercise.exerciseId);

      if (!candidate) {
        // Gate 3. Everything below reads the candidate, so there is nothing
        // further to say about this row.
        fail(3, `${path}.exerciseId`, "This exercise was not in the candidate pool.");
        continue;
      }

      if (!context.userEquipmentSlugs.has(candidate.equipmentSlug)) {
        fail(
          4,
          `${path}.exerciseId`,
          `${candidate.name} needs ${candidate.equipmentSlug}, which the user does not have.`,
        );
      }

      if (context.restrictedPatternSlugs.has(candidate.patternSlug)) {
        fail(
          5,
          `${path}.exerciseId`,
          `${candidate.name} is a ${candidate.patternSlug} movement, which the user has restricted.`,
        );
      }

      if (context.restrictedExerciseIds.has(exercise.exerciseId)) {
        fail(5, `${path}.exerciseId`, `${candidate.name} is restricted for this user.`);
      }

      const targetProblem = validatePlannedTargets(candidate, {
        repMin: exercise.repMin,
        repMax: exercise.repMax,
        targetLoadKg: null,
        targetAssistedLoadKg: null,
        targetRir: exercise.targetRir,
        targetRpe: exercise.targetRpe === null ? null : String(exercise.targetRpe),
        targetDurationSeconds: exercise.targetDurationSeconds,
        targetDistanceM: null,
      });

      if (targetProblem !== null) {
        fail(7, path, targetProblem);
      }
    }
  }
}

/** Gate 9: no day longer than the user said they have. */
function checkBudget(
  draft: PlanDraftPayload,
  context: FirstCycleContext,
  fail: Fail,
): void {
  for (const [index, day] of draft.days.entries()) {
    if (day.isRest) continue;

    const minutes = estimateDayMinutes(day);
    if (minutes > context.profile.maxWorkoutMinutes) {
      fail(
        9,
        `days[${String(index)}].exercises`,
        `This day needs about ${String(minutes)} minutes; the user has ${String(context.profile.maxWorkoutMinutes)}.`,
      );
    }
  }
}
