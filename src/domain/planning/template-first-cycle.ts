import { CYCLE_DAY_COUNT, WEEK_DAY_COUNT } from "@/lib/cycles/plan-input";
import { setVariantFor, variantHasField } from "@/lib/workouts/modality";

import { groupByBucket } from "./candidate-pool";
import {
  PLAN_DRAFT_SCHEMA_VERSION,
  type PlanCandidate,
  type PlanDraftDay,
  type PlanDraftExercise,
  type PlanDraftPayload,
  type PlannerProfile,
} from "./contract";
import { estimateDayMinutes } from "./estimate-duration";
import { layWeekOntoCycle } from "./mirror-week";
import type { TemplateBucket } from "./pattern-slugs";
import { firstWeekWorkoutOffsets, UnsupportedScheduleError } from "./workout-schedule";

/**
 * The deterministic first cycle.
 *
 * This plan needs no model, network, or key. If the current templates cannot
 * fill an explicit requested frequency, they report an unsupported schedule.
 * The AI path exists to write a better one, and this is what ships when it
 * cannot — a gateway outage, a rate limit, a user who has not opted in. It is
 * also what the fake gateway returns, so the whole onboarding journey is
 * testable end to end without a model in the loop.
 *
 * Everything it emits is valid by construction rather than by luck: it draws
 * only from the candidate pool, prescribes only fields the exercise's modality
 * can record, and trims a day until it fits the user's stated budget. Its own
 * test asserts `validateFirstCycle` accepts every shape it produces, which is
 * the claim that matters — a template the gates reject is worse than no
 * template, because it fails after the user has already waited.
 *
 * When a bucket is empty it warns and moves on. A user with two dumbbells has
 * no loaded carries available, and the honest answer is a plan that says so
 * rather than one that quietly drops the slot.
 */

/** Slots in priority order. The estimator trims from the end, so order is a ranking. */
const FULL_BODY: readonly TemplateBucket[] = [
  "knee",
  "hinge",
  "push",
  "pull",
  "core",
  "arms",
];
const UPPER: readonly TemplateBucket[] = [
  "push",
  "pull",
  "push",
  "pull",
  "arms",
  "core",
];
const LOWER: readonly TemplateBucket[] = [
  "knee",
  "hinge",
  "knee",
  "hinge",
  "carry",
  "core",
];
const PUSH_DAY: readonly TemplateBucket[] = ["push", "push", "push", "arms", "core"];
const PULL_DAY: readonly TemplateBucket[] = ["pull", "pull", "pull", "arms", "core"];
const LEG_DAY: readonly TemplateBucket[] = ["knee", "hinge", "knee", "hinge", "carry"];

type DayTemplate = { name: string; slots: readonly TemplateBucket[] };

/**
 * The week's shape, chosen by the number of scheduled workouts.
 *
 * Two or three days cannot support a split — each muscle would be trained once
 * a week at best — so they get full-body days. Four is the classic upper/lower.
 * Five and up can afford push/pull/legs, repeating from the top.
 */
export function weekShape(workoutCount: number): {
  label: string;
  rotation: readonly DayTemplate[];
} {
  if (workoutCount >= 5) {
    return {
      label: "push, pull, legs",
      rotation: [
        { name: "Push", slots: PUSH_DAY },
        { name: "Pull", slots: PULL_DAY },
        { name: "Legs", slots: LEG_DAY },
      ],
    };
  }

  if (workoutCount === 4) {
    return {
      label: "upper / lower",
      rotation: [
        { name: "Upper", slots: UPPER },
        { name: "Lower", slots: LOWER },
      ],
    };
  }

  return {
    label: "full body",
    rotation: [
      { name: "Full body A", slots: FULL_BODY },
      { name: "Full body B", slots: FULL_BODY },
      { name: "Full body C", slots: FULL_BODY },
    ],
  };
}

/** Sets, reps and rest for a slot, by experience and by how deep in the day it is. */
type Prescription = {
  sets: number;
  repMin: number;
  repMax: number;
  holdSeconds: number;
  restSeconds: number;
};

const OPENING_SLOTS = 2;

function prescribe(
  experience: PlannerProfile["experience"],
  slotIndex: number,
): Prescription {
  const opening = slotIndex < OPENING_SLOTS;
  const restSeconds = opening ? 120 : 75;

  if (experience === "advanced") {
    return opening
      ? { sets: 4, repMin: 5, repMax: 8, holdSeconds: 60, restSeconds }
      : { sets: 3, repMin: 8, repMax: 12, holdSeconds: 60, restSeconds };
  }

  if (experience === "intermediate") {
    return opening
      ? { sets: 3, repMin: 6, repMax: 10, holdSeconds: 45, restSeconds }
      : { sets: 3, repMin: 10, repMax: 15, holdSeconds: 45, restSeconds };
  }

  return { sets: 3, repMin: 8, repMax: 12, holdSeconds: 30, restSeconds };
}

/**
 * How a modality progresses, per DATA_MODEL.md's strategy enum.
 *
 * A held position progresses by time and a bodyweight movement by reps; only a
 * loaded lift can add weight, and a first cycle has no weight to add from, so
 * it gets double progression — reps to the top of the range, then load.
 */
function progressionFor(modality: string): string {
  if (modality === "isometric") return "time_progression";
  if (modality === "bodyweight") return "repetition_progression";
  if (modality === "cardio" || modality === "distance") return "time_progression";
  return "double_progression";
}

/**
 * One planned exercise, prescribing only the fields its modality can record.
 *
 * Returns null for a candidate whose variant records neither reps nor duration
 * — nothing meaningful could be written for it, and gate 7 would reject
 * whatever was guessed.
 */
function planExercise(
  candidate: PlanCandidate,
  profile: PlannerProfile,
  slotIndex: number,
): PlanDraftExercise | null {
  const variant = setVariantFor({ modality: candidate.modality });
  const dose = prescribe(profile.experience, slotIndex);

  const repBased = variantHasField(variant, "reps");
  const timeBased = !repBased && variantHasField(variant, "duration");
  if (!repBased && !timeBased) return null;

  // A timed variant has no effort field at all, so an RIR on a plank is a
  // number nothing can log — gate 7's job, avoided here rather than tripped.
  const effort = variantHasField(variant, "effort");

  return {
    exerciseId: candidate.exerciseId,
    allowedActionId: null,
    sets: dose.sets,
    repMin: repBased ? dose.repMin : null,
    repMax: repBased ? dose.repMax : null,
    targetDurationSeconds: repBased ? null : dose.holdSeconds,
    targetRir: effort && profile.effortScale === "rir" ? 2 : null,
    targetRpe: effort && profile.effortScale === "rpe" ? 8 : null,
    restSeconds: dose.restSeconds,
    progressionStrategy: progressionFor(candidate.modality),
    sourceType: "established",
    explanation: explain(candidate, slotIndex, repBased),
  };
}

function explain(
  candidate: PlanCandidate,
  slotIndex: number,
  repBased: boolean,
): string {
  const position = slotIndex < OPENING_SLOTS ? "Opens the session" : "Accessory work";
  const measure = repBased ? "in the prescribed rep range" : "held for the target time";
  return `${position}: ${candidate.name}, ${measure}.`;
}

/**
 * Walks a bucket, handing out a different exercise each time it is asked.
 *
 * The cursor is per bucket and shared across the week, so a three-day full-body
 * week gets three different knee-dominant movements rather than the same squat
 * on Monday, Wednesday and Friday. It wraps when the bucket runs short — three
 * days from a two-exercise bucket repeats, which is better than an empty slot.
 */
function makePicker(pool: readonly PlanCandidate[]) {
  const buckets = groupByBucket(pool);
  const cursor = new Map<string, number>();

  return {
    has: (bucket: TemplateBucket) => (buckets.get(bucket)?.length ?? 0) > 0,
    /** The next candidate in the bucket that this day has not used yet. */
    next: (bucket: TemplateBucket, usedToday: ReadonlySet<string>) => {
      const available = buckets.get(bucket);
      if (!available || available.length === 0) return null;

      const start = cursor.get(bucket) ?? 0;

      for (let step = 0; step < available.length; step += 1) {
        const index = (start + step) % available.length;
        const candidate = available[index] as PlanCandidate;

        if (!usedToday.has(candidate.exerciseId)) {
          cursor.set(bucket, (index + 1) % available.length);
          return candidate;
        }
      }

      return null;
    },
  };
}

export function templateFirstCycle(
  profile: PlannerProfile,
  pool: readonly PlanCandidate[],
  startsOn: string,
  /** The cycle's length: fourteen, or a first cycle's days through Sunday. */
  dayCount: number = CYCLE_DAY_COUNT,
): PlanDraftPayload {
  const warnings: string[] = [];
  const warn = (message: string) => {
    if (!warnings.includes(message)) warnings.push(message);
  };

  const scheduled = new Set(firstWeekWorkoutOffsets(profile, startsOn));
  const shape = weekShape(scheduled.size);
  const picker = makePicker(pool);

  if (scheduled.size === 0) {
    warn("No training days were available, so this cycle is all rest.");
  }
  if (pool.length === 0) {
    warn("No exercises matched the equipment on hand, so no sessions were planned.");
  }

  // Week one only. Every later date copies the day on the same weekday, so the
  // schedule stays honest and each week has the same sessions to beat — which
  // is what the cycle is for. The same layout the model's week goes through, so
  // there is one implementation of "the week, repeated across the cycle".
  const firstWeek: PlanDraftDay[] = [];
  let trainingIndex = 0;

  for (let dayOffset = 0; dayOffset < WEEK_DAY_COUNT; dayOffset += 1) {
    if (!scheduled.has(dayOffset)) {
      firstWeek.push({ dayOffset, name: "Rest", isRest: true, exercises: [] });
      continue;
    }

    const template = shape.rotation[
      trainingIndex % shape.rotation.length
    ] as DayTemplate;
    trainingIndex += 1;

    const exercises = fillDay(template, picker, profile, warn);
    const trimmed = trimToBudget(exercises, profile.maxWorkoutMinutes, pool);

    if (trimmed.length === 0 && profile.workoutsPerWeek != null) {
      throw new UnsupportedScheduleError(
        `The current template cannot fill ${String(profile.workoutsPerWeek)} workouts per week with your available exercises and ${String(profile.maxWorkoutMinutes)}-minute limit. Review your equipment, restrictions, session time, or requested frequency in Settings, then generate again.`,
      );
    }

    if (trimmed.length < exercises.length && trimmed.length === 0) {
      warn(
        `A ${String(profile.maxWorkoutMinutes)}-minute session is too short for a full workout, so some days are rest.`,
      );
    }

    firstWeek.push({
      dayOffset,
      name: trimmed.length === 0 ? "Rest" : template.name,
      isRest: trimmed.length === 0,
      exercises: trimmed,
    });
  }

  const days = layWeekOntoCycle(firstWeek, dayCount);

  const sessionsPerWeek = firstWeek.filter((day) => !day.isRest).length;

  return {
    schemaVersion: PLAN_DRAFT_SCHEMA_VERSION,
    cycleTitle: `First cycle: ${shape.label}`,
    summary: summarize(shape.label, sessionsPerWeek),
    warnings,
    days,
  };
}

function fillDay(
  template: DayTemplate,
  picker: ReturnType<typeof makePicker>,
  profile: PlannerProfile,
  warn: (message: string) => void,
): PlanDraftExercise[] {
  const exercises: PlanDraftExercise[] = [];
  const usedToday = new Set<string>();

  for (const bucket of template.slots) {
    if (!picker.has(bucket)) {
      warn(`No ${bucket} exercises are available with the equipment on hand.`);
      continue;
    }

    const candidate = picker.next(bucket, usedToday);
    if (!candidate) continue;

    const planned = planExercise(candidate, profile, exercises.length);
    if (!planned) continue;

    usedToday.add(candidate.exerciseId);
    exercises.push(planned);
  }

  return exercises;
}

/**
 * Drops slots from the end until the day fits.
 *
 * From the end because the slot order is a priority order: the compound that
 * opens the day is the one worth keeping when there is only time for two
 * things, and the arm work at the bottom is what a short session loses.
 */
function trimToBudget(
  exercises: readonly PlanDraftExercise[],
  maxWorkoutMinutes: number,
  pool: readonly PlanCandidate[],
): PlanDraftExercise[] {
  const kept = [...exercises];

  while (
    kept.length > 0 &&
    estimateDayMinutes({
      exercises: kept.map((exercise) => ({
        ...exercise,
        laterality: pool.find(
          (candidate) => candidate.exerciseId === exercise.exerciseId,
        )?.laterality,
      })),
    }) > maxWorkoutMinutes
  ) {
    kept.pop();
  }

  return kept;
}

function summarize(label: string, sessionsPerWeek: number): string {
  if (sessionsPerWeek === 0) {
    return "A cycle of rest — nothing could be scheduled from the answers given.";
  }

  const sessions =
    sessionsPerWeek === 1 ? "one session" : `${String(sessionsPerWeek)} sessions`;
  return `Your first cycle of ${label} training, ${sessions} a week. Each week repeats the same sessions, so every session has a number to beat.`;
}
