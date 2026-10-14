import type {
  CoachActionOffer,
  CoachContext,
  CoachReplyInput,
} from "@/server/ai/gateway/types";

/**
 * One coach turn's worth of allowlisted context, as the conversation service
 * would assemble it: a two-day plan, one exercise with a log, and every kind of
 * offer the server can make. Tests reach for it so that the gateway, the fake
 * and the schema all speak about the same ids.
 */

export const COACH_TODAY = "2026-09-07";
export const COACH_PLANNED_EXERCISE_ID = "0192f2c2-9f3a-7000-8000-00000000a001";
export const COACH_EXERCISE_ID = "0192f2c2-9f3a-7000-8000-00000000e001";
export const COACH_REPLACEMENT_ID = "0192f2c2-9f3a-7000-8000-00000000e002";
export const COACH_OPTION_ID = "opt-keep-a001";

export const coachContext: CoachContext = {
  today: COACH_TODAY,
  unit: "kg",
  cycle: {
    id: "0192f2c2-9f3a-7000-8000-00000000c001",
    revision: 3,
    startsOn: "2026-09-07",
    endsOn: "2026-09-20",
    goal: "Build strength",
    source: "ai",
    days: [
      {
        dayOffset: 0,
        date: "2026-09-07",
        name: "Full body A",
        isRest: false,
        trained: false,
        exercises: [
          {
            plannedExerciseId: COACH_PLANNED_EXERCISE_ID,
            exerciseId: COACH_EXERCISE_ID,
            name: "Barbell Back Squat",
            sets: 3,
            repMin: 5,
            repMax: 8,
            targetLoad: 60,
            targetDurationSeconds: null,
            restSeconds: 150,
            progressionStrategy: "double_progression",
            note: null,
          },
        ],
      },
      {
        dayOffset: 1,
        date: "2026-09-08",
        name: "Rest",
        isRest: true,
        trained: false,
        exercises: [],
      },
    ],
  },
  profile: {
    goal: "Build strength",
    experience: "beginner",
    availableDays: [1, 3, 5],
    workoutsPerWeek: 3,
    maxWorkoutMinutes: 60,
    effortScale: "rir",
    unitSystem: "metric",
    restrictions: [],
  },
  equipmentSlugs: ["barbell"],
  checkin: {
    energy: 4,
    soreness: 2,
    sleepQuality: 3,
    bodyweightKg: 78.5,
  },
  history: [
    {
      exerciseId: COACH_EXERCISE_ID,
      name: "Barbell Back Squat",
      completedSessions: 2,
      lastPerformedOn: "2026-09-04",
      lastWorkingSets: [{ weight: 60, reps: 8, seconds: null }],
      painFlagged: false,
    },
  ],
};

export const coachOffers: CoachActionOffer[] = [
  { kind: "rest_today", available: true, reason: null },
  { kind: "reset_plan", available: true, reason: null },
  {
    kind: "swap_days",
    available: true,
    reason: null,
    // The dates a swap may name, matching the two-day plan above.
    eligibleDates: [
      { date: "2026-09-07", name: "Full body A", isRest: false },
      { date: "2026-09-08", name: "Rest", isRest: true },
    ],
    trainedDates: [],
  },
  {
    kind: "target_option",
    optionId: COACH_OPTION_ID,
    plannedExerciseId: COACH_PLANNED_EXERCISE_ID,
    exerciseName: "Barbell Back Squat",
    dayOffset: 0,
    mode: "keep",
    summary: "3 × 5–8 at 60 kg",
  },
  {
    kind: "substitute",
    plannedExerciseId: COACH_PLANNED_EXERCISE_ID,
    exerciseName: "Barbell Back Squat",
    dayOffset: 0,
    candidates: [{ exerciseId: COACH_REPLACEMENT_ID, name: "Goblet Squat" }],
  },
];

export function coachReplyInput(
  overrides: Partial<CoachReplyInput> = {},
): CoachReplyInput {
  return {
    userId: "user-1",
    preferences: {
      coachName: "Kai",
      coachPersonality: "supportive",
      coachResponseLength: "concise",
    },
    context: coachContext,
    offers: coachOffers,
    editLimits: [],
    history: [],
    historyTrimmed: false,
    message: "How does today look?",
    ...overrides,
  };
}
