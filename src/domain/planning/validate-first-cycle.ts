import {
  CYCLE_DAY_COUNT,
  cyclePlanSchema,
  type CyclePlan,
} from "@/lib/cycles/plan-input";
import { planWeeks } from "@/lib/cycles/cycle-length";
import { targetRirOf } from "@/domain/progression/effort";
import {
  seededSourceOf,
  startingLoadKey,
  type StartingLoadRecord,
} from "@/domain/progression/starting-load";
import { strategyAllowsModality } from "@/domain/progression/strategy-map";
import { validatePlannedTargets } from "@/domain/workouts/planned-targets";
import { scheduleIssue } from "@/lib/onboarding/training-schedule";

import type { PlanCandidate, PlanDraftPayload, PlannerProfile } from "./contract";
import { estimateDayMinutes, type TimedExercise } from "./estimate-duration";
import { bucketForSlug } from "./pattern-slugs";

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

/**
 * Every gate a draft can fail, in the numbering AI_SAFETY.md uses.
 *
 * Wider than what this module checks: 11 to 13 are the review gates in
 * `validate-next-cycle.ts`, and they report through the same `GateError` so one
 * `validation_errors` column and one piece of UI copy cover both walls.
 */
export type GateId = 1 | 2 | 3 | 4 | 5 | 7 | 8 | 9 | 11 | 12 | 13;

export type GateError = {
  gate: GateId;
  /** Where in the draft, e.g. `days[3].exercises[1].exerciseId`. */
  path: string;
  message: string;
};

/** Everything the gates need to know about the user they are protecting. */
export type GateContext = {
  /** ISO local date of day offset 0. */
  startsOn: string;
  /**
   * How many days this cycle must have: fourteen, or a first cycle's length
   * through its first Sunday at least thirteen days out (`cycleDayCount`).
   * Absent means fourteen, which is every next cycle's.
   */
  dayCount?: number;
  profile: PlannerProfile;
  /** The pool the draft was generated from, by exercise id. */
  candidatesById: ReadonlyMap<string, PlanCandidate>;
  userEquipmentSlugs: ReadonlySet<string>;
  restrictedPatternSlugs: ReadonlySet<string>;
  restrictedExerciseIds: ReadonlySet<string>;
};

export type FirstCycleContext = GateContext & {
  /**
   * Mints the client-side ids `CyclePlan` requires. Injected so a test can make
   * the conversion deterministic; production passes `uuidv7`.
   */
  newId: () => string;
};

export type FirstCycleResult =
  | { ok: true; plan: CyclePlan; warnings: string[] }
  | { ok: false; errors: GateError[] };

/**
 * What gates 2 to 9 actually read off a day.
 *
 * Structural, because the same questions are asked twice about two different
 * shapes: of a generated draft before anything is written, and of the stored
 * rows again when the user approves it. Both satisfy this; sharing it means the
 * approval-time re-check runs the same code rather than a second implementation
 * that would drift from the first one gate at a time.
 */
export type GateExercise = Omit<TimedExercise, "patternBucket"> & {
  exerciseId: string;
  /** Absent on the drafts that carry no load; a stored row always states one. */
  targetLoadKg?: number | null | undefined;
  targetRir: number | null;
  targetRpe: number | null;
  /**
   * One of `PROGRESSION_STRATEGIES`. Optional because both real callers — a
   * parsed draft and a stored plan — always state it, while a fixture asking
   * only about schedules or budgets has no reason to; an absent strategy is
   * read as `manual`, which no rule here restricts.
   */
  progressionStrategy?: string | null | undefined;
};

export type GateDay = {
  groups?:
    | readonly {
        id: string;
        kind: string;
        rounds: number | null;
        restSecondsAfter: number | null;
      }[]
    | undefined;
  dayOffset: number;
  isRest: boolean;
  exercises: readonly GateExercise[];
};

/** The weekday (0 = Sunday) that a day offset falls on. */
export function weekdayForOffset(startsOn: string, dayOffset: number): number {
  const date = new Date(`${startsOn}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + dayOffset);
  return date.getUTCDay();
}

/**
 * The draft as a `CyclePlan`, ready for `cyclePlanSchema`.
 *
 * Load travels only when the draft states one, which a first cycle never does:
 * no history means no basis for a number, and a made-up 60 kg is exactly the
 * kind of confident fabrication the safety chain exists to stop — so the
 * schema that reads model output has no field for it and the logger asks for
 * the weight on the first set. A deterministic next cycle does have a basis,
 * having read the weight off the log through the progression engine, and its
 * number is carried through here rather than dropped and re-derived.
 */
export function toCyclePlan(
  draft: PlanDraftPayload,
  context: Pick<FirstCycleContext, "startsOn" | "newId"> &
    Partial<Pick<FirstCycleContext, "candidatesById">>,
): unknown {
  const seeded = new Map(
    (draft.startingLoads ?? []).map((record) => [
      startingLoadKey(record.dayOffset, record.exerciseId),
      record,
    ]),
  );
  return {
    startsOn: context.startsOn,
    goal: draft.cycleTitle,
    days: draft.days.map((day) => {
      const ids = new Map(
        (day.groups ?? []).map((group) => [group.id, context.newId()]),
      );
      return {
        dayOffset: day.dayOffset,
        name: day.name,
        isRest: day.isRest,
        estimatedMinutes: day.isRest
          ? null
          : estimateDayMinutes({
              ...day,
              exercises: day.exercises.map((exercise) => {
                const candidate = context.candidatesById?.get(exercise.exerciseId);
                return {
                  ...exercise,
                  laterality: candidate?.laterality,
                  patternBucket: bucketForSlug(candidate?.patternSlug),
                };
              }),
            }),
        groups: (day.groups ?? []).map((group) => ({
          ...group,
          id: ids.get(group.id),
        })),
        exercises: day.exercises.map((exercise) => ({
          id: context.newId(),
          exerciseId: exercise.exerciseId,
          groupId:
            exercise.groupId == null
              ? null
              : (ids.get(exercise.groupId) ?? exercise.groupId),
          plannedSets: exercise.plannedSets,
          sets: exercise.sets,
          repMin: exercise.repMin,
          repMax: exercise.repMax,
          targetLoadKg: exercise.targetLoadKg ?? null,
          ...seededLoadSource(seeded, day.dayOffset, exercise),
          targetAssistedLoadKg: null,
          targetRir: targetRirOf(exercise),
          targetRpe: null,
          targetDurationSeconds: exercise.targetDurationSeconds,
          targetDistanceM: null,
          restSeconds: exercise.restSeconds,
          progressionStrategy: exercise.progressionStrategy,
          sourceType: exercise.sourceType,
          note: exercise.explanation,
        })),
      };
    }),
  };
}

/**
 * The source a draft row's load is stored with, when the app seeded it. Kept
 * only while the row still carries the weight that was seeded: a number edited
 * since is nobody's recorded history.
 */
function seededLoadSource(
  seeded: ReadonlyMap<string, StartingLoadRecord>,
  dayOffset: number,
  exercise: { exerciseId: string; targetLoadKg?: number | null | undefined },
): { targetLoadSource?: ReturnType<typeof seededSourceOf> } {
  const record = seeded.get(startingLoadKey(dayOffset, exercise.exerciseId));
  return record !== undefined && record.loadKg === exercise.targetLoadKg
    ? { targetLoadSource: seededSourceOf(record.source) }
    : {};
}

export function validateFirstCycle(
  draft: PlanDraftPayload,
  context: FirstCycleContext,
): FirstCycleResult {
  const errors: GateError[] = [];
  const fail = (gate: GateId, path: string, message: string) => {
    errors.push({ gate, path, message });
  };

  checkShape(draft, context.dayCount ?? CYCLE_DAY_COUNT, fail);
  checkGeneratedGroups(draft, fail);
  checkSchedule(draft.days, context, fail);
  checkExercises(draft.days, context, fail);
  checkBudget(draft.days, context, fail);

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

/**
 * The gates again, on the rows as they now stand, at the moment a person
 * approves them.
 *
 * Between generation and approval the world moves: equipment gets unticked, a
 * restriction gets added, an exercise gets retired, the user edits a day onto a
 * weekday they do not train. The draft was safe when it was written; this asks
 * whether it is still safe to make live.
 *
 * Gates 1 and 8 are absent because the caller has already run them — the stored
 * tree is parsed with `cyclePlanSchema`, which is what gate 8 is, and the day
 * count was checked against the start date when the cycle was written. Re-running
 * them here would only assert the parse twice.
 */
export function revalidateStoredCycle(
  plan: CyclePlan,
  context: Omit<GateContext, "startsOn" | "dayCount">,
): GateError[] {
  const errors: GateError[] = [];
  const fail = (gate: GateId, path: string, message: string) => {
    errors.push({ gate, path, message });
  };

  // The stored plan carries the date it was written for and its own length;
  // the schedule gate reads weekdays and plan weeks against those, not against
  // the day of the approval.
  const scoped: GateContext = {
    ...context,
    startsOn: plan.startsOn,
    dayCount: plan.days.length,
  };

  checkSchedule(plan.days, scoped, fail);
  checkGroupLayout(plan.days, fail);
  checkExercises(plan.days, scoped, fail);
  checkBudget(plan.days, scoped, fail);

  return errors;
}

function checkGeneratedGroups(draft: PlanDraftPayload, fail: Fail): void {
  checkGroupLayout(draft.days, fail);
}

function checkGroupLayout(days: readonly GateDay[], fail: Fail): void {
  const allIds = new Set<string>();
  days.forEach((day, dayIndex) => {
    const groups = day.groups ?? [];
    const ids = new Set(groups.map((group) => group.id));
    for (const exercise of day.exercises) {
      if (exercise.groupId != null && !ids.has(exercise.groupId))
        fail(
          8,
          `days[${dayIndex}].groups`,
          "Group references must stay on the same day.",
        );
    }
    for (const group of groups) {
      if (allIds.has(group.id))
        fail(
          8,
          `days[${dayIndex}].groups`,
          "Group IDs must be unique across the cycle.",
        );
      allIds.add(group.id);
      if (group.kind === "normal") continue;
      const members = day.exercises
        .map((exercise, index) => ({ exercise, index }))
        .filter((member) => member.exercise.groupId === group.id);
      if (
        day.isRest ||
        members.length < 2 ||
        members.some(
          (member, index) => member.index !== (members[0]?.index ?? 0) + index,
        )
      ) {
        fail(
          8,
          `days[${dayIndex}].groups`,
          "Supersets and circuits need at least two consecutive members on a training day.",
        );
      }
      if (
        group.rounds == null ||
        group.restSecondsAfter == null ||
        members.some((member) => member.exercise.sets !== group.rounds)
      ) {
        fail(
          8,
          `days[${dayIndex}].groups`,
          "Group rounds must match every member's set count, with explicit group rest.",
        );
      }
    }
  });
}

type Fail = (gate: GateId, path: string, message: string) => void;

/** Gate 1: exactly `dayCount` distinct offsets, 0 to `dayCount - 1`. */
function checkShape(draft: PlanDraftPayload, dayCount: number, fail: Fail): void {
  if (draft.days.length !== dayCount) {
    fail(
      1,
      "days",
      `This cycle is ${String(dayCount)} days; the draft has ${String(draft.days.length)}.`,
    );
    return;
  }

  const offsets = new Set(draft.days.map((day) => day.dayOffset));
  if (offsets.size !== dayCount) {
    fail(1, "days", "Two days share a day offset.");
  }

  for (const [index, day] of draft.days.entries()) {
    if (day.dayOffset < 0 || day.dayOffset >= dayCount) {
      fail(
        1,
        `days[${String(index)}].dayOffset`,
        `Day offset ${String(day.dayOffset)} is outside the cycle.`,
      );
    }
  }
}

/**
 * Gate 2: offered weekdays and an explicit requested count in each plan week.
 *
 * Plan weeks come from `planWeeks`, counted back from the cycle's last day. A
 * full week holds exactly the requested count. A first cycle's short lead-in
 * week is the tail of the planned week — the Wednesday-to-Sunday of it, for a
 * Wednesday start — so it holds at most that many and may hold none.
 */
function checkSchedule(
  days: readonly GateDay[],
  context: GateContext,
  fail: Fail,
): void {
  const available = new Set(context.profile.availableDays);
  const issue = scheduleIssue(context.profile);
  if (issue) fail(2, "days", issue);

  // Older profiles never promised a session count. Keep their saved drafts
  // approvable until the user explicitly chooses a frequency.
  const requested = context.profile.workoutsPerWeek;
  if (requested != null && !issue) {
    const dayCount = context.dayCount ?? CYCLE_DAY_COUNT;
    for (const [index, week] of planWeeks(dayCount).entries()) {
      const actual = days.filter(
        (day) =>
          !day.isRest && day.dayOffset >= week.first && day.dayOffset <= week.last,
      ).length;
      const leadIn = week.last - week.first + 1 < 7;
      if (leadIn ? actual > requested : actual !== requested) {
        fail(
          2,
          "days",
          `Week ${String(index + 1)} has ${String(actual)} workouts; your schedule requests ${leadIn ? "at most" : "exactly"} ${String(requested)}. Regenerate or edit the draft to match your current schedule.`,
        );
      }
    }
  }

  for (const [index, day] of days.entries()) {
    if (day.isRest) continue;

    if (requested != null && day.exercises.length === 0) {
      fail(
        2,
        `days[${String(index)}].exercises`,
        "A requested workout must contain at least one exercise.",
      );
    }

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
  days: readonly GateDay[],
  context: GateContext,
  fail: Fail,
): void {
  for (const [dayIndex, day] of days.entries()) {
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
        plannedSets: exercise.plannedSets,
        repMin: exercise.repMin,
        repMax: exercise.repMax,
        // A load on an exercise that cannot hold one — a plank, a treadmill
        // interval — is caught here rather than at the insert.
        targetLoadKg:
          exercise.targetLoadKg == null ? null : String(exercise.targetLoadKg),
        targetAssistedLoadKg: null,
        targetRir: exercise.targetRir,
        targetRpe: exercise.targetRpe === null ? null : String(exercise.targetRpe),
        targetDurationSeconds: exercise.targetDurationSeconds,
        targetDistanceM: null,
      });

      if (targetProblem !== null) {
        fail(7, path, targetProblem);
      }

      /*
       * Gate 7 again, about the rule rather than the numbers: the percentage,
       * volume and wave rules each need a maximum in kilograms or a plate to
       * add, and a plank, a treadmill interval and a bodyweight movement have
       * neither. Same gate because it is the same question — a target this
       * exercise could never be given.
       */
      const strategy = exercise.progressionStrategy ?? "manual";
      if (!strategyAllowsModality(strategy, candidate.modality, candidate.assisted)) {
        fail(
          7,
          `${path}.progressionStrategy`,
          candidate.assisted === true
            ? `${candidate.name} is an assisted exercise, so it cannot progress by "${strategy}", which reads a maximum in kilograms.`
            : `${candidate.name} is a ${candidate.modality} exercise, so it cannot progress by "${strategy}", which reads a maximum in kilograms.`,
        );
      }
    }
  }
}

/**
 * The minutes gate 9 prices a day at: the day's own estimator with each
 * exercise's laterality and pattern read off the pool, so a stored day is
 * priced exactly as a generated one.
 */
export function gateDayMinutes(
  day: GateDay,
  context: Pick<GateContext, "candidatesById">,
): number {
  return estimateDayMinutes({
    ...day,
    exercises: day.exercises.map((exercise) => {
      const candidate = context.candidatesById.get(exercise.exerciseId);
      return {
        ...exercise,
        laterality: candidate?.laterality,
        patternBucket: bucketForSlug(candidate?.patternSlug),
      };
    }),
  });
}

/** Gate 9: no day longer than the user said they have. */
function checkBudget(days: readonly GateDay[], context: GateContext, fail: Fail): void {
  for (const [index, day] of days.entries()) {
    if (day.isRest) continue;

    const minutes = gateDayMinutes(day, context);
    if (minutes > context.profile.maxWorkoutMinutes) {
      fail(
        9,
        `days[${String(index)}].exercises`,
        `This day needs about ${String(minutes)} minutes; the user has ${String(context.profile.maxWorkoutMinutes)}.`,
      );
    }
  }
}
