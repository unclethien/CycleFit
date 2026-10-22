import type { PlanCandidate } from "@/domain/planning/contract";

import { planCandidate } from "./plan-candidate";

/**
 * A gym's worth of candidates with the names, patterns and muscle tags the
 * imported catalog gives them.
 *
 * Template tests build a pool of generic "pattern 0" exercises, which is right
 * for slots that read only a pattern and wrong for the lifts a trainer names:
 * a shoulder press, a lateral raise and a shrug are found by name, and the
 * catalog files pull-aparts, wall angels and battle-rope claps under the same
 * patterns. Each row below is one the workbook holds, listed in the order the
 * candidate pool would hand it over (plain lifts first), with the broad muscle
 * group the importer files under `target`.
 */

type Row = [
  name: string,
  patternSlug: string,
  muscles: string,
  equipmentSlug?: string,
  overrides?: Partial<PlanCandidate>,
];

const CATALOG_ROWS: readonly Row[] = [
  // Chest.
  ["Barbell Bench Press", "horizontal-push", "chest"],
  ["Double Dumbbell Bench Press", "horizontal-push", "chest", "dumbbell"],
  ["Barbell Incline Bench Press", "horizontal-push", "chest"],
  ["Double Dumbbell Incline Bench Press", "horizontal-push", "chest", "dumbbell"],
  ["Barbell Decline Bench Press", "horizontal-push", "chest"],
  ["Barbell Close Grip Bench Press", "horizontal-push", "chest"],
  ["Double Cable Chest Fly", "horizontal-adduction", "chest", "cable"],
  ["Double Dumbbell Chest Fly", "horizontal-adduction", "chest", "dumbbell"],
  // Shoulders: presses, then the lateral raises and what shares their pattern.
  ["Barbell Half Kneeling Overhead Press", "vertical-push", "shoulders"],
  ["Barbell Overhead Press", "vertical-push", "shoulders"],
  ["Double Dumbbell Arnold Press", "vertical-push", "shoulders", "dumbbell"],
  ["EZ Bar Overhead Press", "vertical-push", "shoulders", "ez-bar"],
  ["Bodyweight Standing Wall Angels", "vertical-push", "shoulders", "bodyweight"],
  ["Superband Assisted Dips", "vertical-push", "triceps", "superband"],
  ["Battle Rope Clap", "shoulder-abduction", "shoulders", "battle-ropes"],
  ["Double Dumbbell Lateral Raise", "shoulder-abduction", "shoulders", "dumbbell"],
  [
    "Double Dumbbell Seated Lateral Raise",
    "shoulder-abduction",
    "shoulders",
    "dumbbell",
  ],
  ["Resistance Band Pull Apart", "shoulder-abduction", "shoulders", "resistance-band"],
  ["Single Arm Cable Lateral Raise", "shoulder-abduction", "shoulders", "cable"],
  // Triceps and biceps.
  ["Barbell Floor Skull Crusher", "elbow-extension", "triceps"],
  ["Cable Rope Floor Skull Crusher", "elbow-extension", "triceps", "cable"],
  ["EZ Bar Decline Bench Skull Crusher", "elbow-extension", "triceps", "ez-bar"],
  ["Barbell Bicep Curl", "elbow-flexion", "biceps"],
  ["Double Dumbbell Bicep Curl", "elbow-flexion", "biceps", "dumbbell"],
  ["Cable Guillotine Curl", "elbow-flexion", "biceps", "cable"],
  // Back and traps.
  ["Bar Chin Up", "vertical-pull", "biceps", "pull-up-bar"],
  ["Bar Pull Up", "vertical-pull", "back", "pull-up-bar"],
  ["Cable Reverse Grip Lat Pulldown", "vertical-pull", "back", "cable"],
  ["Barbell Bent Over Row", "horizontal-pull", "back"],
  ["Double Dumbbell Bent Over Row", "horizontal-pull", "back", "dumbbell"],
  ["Cable Rope Seated Row", "horizontal-pull", "back", "cable"],
  ["Barbell Shrug", "scapular-elevation", "trapezius"],
  ["Double Dumbbell Shrug", "scapular-elevation", "trapezius", "dumbbell"],
  [
    "Double Dumbbell Tall Kneeling Shrug",
    "scapular-elevation",
    "trapezius",
    "dumbbell",
  ],
  // Legs.
  ["Barbell Sumo Deadlift", "hip-hinge", "back"],
  ["Barbell Conventional Deadlift", "hip-hinge", "back"],
  ["Barbell Romanian Deadlift", "hip-hinge", "hamstrings"],
  ["Barbell Rack Pull", "hip-hinge", "back"],
  ["Barbell High Bar Back Squat", "knee-dominant", "quadriceps"],
  ["Barbell Front Rack Squat", "knee-dominant", "quadriceps"],
  ["Barbell Back Rack Split Squat", "knee-dominant", "quadriceps"],
  ["Barbell Lunge", "knee-dominant", "quadriceps"],
  ["Dumbbell Step Up", "knee-dominant", "quadriceps", "dumbbell"],
  ["Barbell Hip Thrust", "hip-extension", "glutes"],
  // Core.
  [
    "Ab Wheel Kneeling Rollout",
    "anti-extension",
    "abdominals",
    "ab-wheel",
    { modality: "isometric" },
  ],
  [
    "Bodyweight Plank",
    "isometric-hold",
    "abdominals",
    "bodyweight",
    { modality: "isometric" },
  ],
  [
    "Cable Rope Russian Twist",
    "rotational",
    "abdominals",
    "cable",
    { modality: "isometric" },
  ],
];

/** The cardio machines a commercial gym has. The template never draws these as lifts. */
const CARDIO_ROWS: readonly Row[] = [
  [
    "Treadmill Walk",
    "locomotion",
    "quadriceps",
    "treadmill",
    { modality: "cardio", laterality: null },
  ],
  [
    "12-3-30 Incline Treadmill Walk",
    "locomotion",
    "quadriceps",
    "treadmill",
    { modality: "cardio", laterality: null },
  ],
];

/**
 * The gym pool. `without` drops lifts by name, for a pool a user's equipment
 * or restrictions have thinned.
 */
export function catalogPool(
  options: { without?: RegExp; cardio?: boolean } = {},
): PlanCandidate[] {
  const rows = [...CATALOG_ROWS, ...(options.cardio === false ? [] : CARDIO_ROWS)];

  return rows
    .filter(([name]) => !options.without?.test(name))
    .map(([name, patternSlug, muscles, equipmentSlug, overrides]) =>
      planCandidate(name, patternSlug, {
        equipmentSlug: equipmentSlug ?? "barbell",
        targetMuscles: [muscles],
        ...overrides,
      }),
    );
}
