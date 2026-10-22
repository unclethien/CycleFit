import {
  CARDIO_BLOCK_MINUTES,
  MIN_MINUTES_FOR_CARDIO,
} from "@/domain/planning/day-kind";
import {
  TRAINING_EXPERIENCE_LABELS,
  restPreferenceLabel,
} from "@/lib/onboarding/labels";
import type { OnboardingInput } from "@/lib/onboarding/profile";
import { fromCentimetres } from "@/lib/workouts/height-units";
import {
  entryUnitFor,
  formatLoad,
  fromKilograms,
  type UnitSystem,
} from "@/lib/workouts/load-units";

/**
 * One line per finished step, read back on the last one before the plan is
 * written.
 *
 * The answers arrive as the form holds them, which is partly typed and partly
 * unanswered, so every part is optional here and a missing one is left out of
 * the line rather than printed as a blank. Nothing is judged: the schema has
 * already passed each step on its way through Continue.
 */

const SHORT_DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

type Answers = Partial<OnboardingInput>;

const join = (parts: readonly (string | null)[]): string =>
  parts.filter((part): part is string => part !== null && part !== "").join(" · ");

function height(cm: number | undefined, units: UnitSystem): string | null {
  if (cm === undefined) return null;
  if (units === "metric") return `${String(cm)} cm`;
  const { feet, inches } = fromCentimetres(cm);
  return `${String(feet)} ft ${String(inches)} in`;
}

function weight(kg: number | undefined, units: UnitSystem): string | null {
  if (kg === undefined) return null;
  const unit = entryUnitFor(units);
  return `${formatLoad(fromKilograms(kg, unit))} ${unit}`;
}

function plural(count: number, one: string, many: string): string {
  return `${String(count)} ${count === 1 ? one : many}`;
}

export function aboutYouSummary(answers: Answers): string {
  const units = answers.unitSystem ?? "metric";
  const experience = answers.trainingExperience;
  return join([
    height(answers.heightCm, units),
    weight(answers.bodyweightKg, units),
    experience ? TRAINING_EXPERIENCE_LABELS[experience].label : null,
    answers.primaryGoal?.trim() ?? null,
  ]);
}

export function yourWeekSummary(answers: Answers): string {
  const days = [...new Set(answers.availableDays ?? [])].sort((a, b) => a - b);
  const perWeek = answers.workoutsPerWeek;
  return join([
    days.length === 0 ? null : days.map((day) => SHORT_DAYS[day] ?? "").join(" "),
    perWeek === null || perWeek === undefined
      ? "every available day"
      : `${String(perWeek)} a week`,
    answers.maxWorkoutMinutes === undefined
      ? null
      : `${String(answers.maxWorkoutMinutes)} min`,
    answers.includeCardio === true &&
    answers.maxWorkoutMinutes !== undefined &&
    answers.maxWorkoutMinutes >= MIN_MINUTES_FOR_CARDIO
      ? `${String(CARDIO_BLOCK_MINUTES)} min cardio`
      : null,
    answers.restPreference === undefined
      ? null
      : restPreferenceLabel(
          answers.restPreference,
          answers.trainingExperience ?? "beginner",
        ).label.toLowerCase(),
  ]);
}

export function equipmentSummary(answers: Answers): string {
  const restrictions = (answers.restrictions ?? []).filter(
    (restriction) => restriction.description.trim() !== "",
  ).length;
  return join([
    plural((answers.equipmentSlugs ?? []).length, "item", "items"),
    restrictions === 0
      ? "no restrictions"
      : plural(restrictions, "restriction", "restrictions"),
  ]);
}
