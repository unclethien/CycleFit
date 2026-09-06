import { z } from "zod";

export const availableDaysSchema = z
  .array(z.int().min(0).max(6))
  .transform((days) => [...new Set(days)].sort((a, b) => a - b))
  .pipe(
    z
      .array(z.int().min(0).max(6))
      .min(2, "Pick at least two days you can train.")
      .max(7),
  );

export const workoutsPerWeekSchema = z
  .int()
  .min(2, "Choose at least two workouts per week.")
  .max(7)
  .nullable()
  .optional();

export function scheduleIssue(schedule: {
  availableDays?: number[] | null | undefined;
  workoutsPerWeek?: number | null | undefined;
}): string | null {
  if (schedule.workoutsPerWeek == null) return null;
  if (
    !Number.isInteger(schedule.workoutsPerWeek) ||
    schedule.workoutsPerWeek < 2 ||
    schedule.workoutsPerWeek > 7
  )
    return "Choose between two and seven workouts per week.";
  if (
    schedule.availableDays !== undefined &&
    schedule.workoutsPerWeek > new Set(schedule.availableDays ?? []).size
  )
    return "Workouts per week cannot exceed your available days.";
  return null;
}

/** Null keeps the legacy schedule: every available weekday. */
export function requestedWorkouts(schedule: {
  availableDays: number[];
  workoutsPerWeek?: number | null | undefined;
}): number {
  return schedule.workoutsPerWeek ?? new Set(schedule.availableDays).size;
}
