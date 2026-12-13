import { dayDate } from "@/lib/cycles/describe";
import type { TodayCard } from "@/lib/workouts/today-card";

/**
 * Today's title: the day's workout, because that is what the screen is opened
 * for. The greeting stays as a small line above it.
 *
 * A workout under way leads, then the planned day. Days that are not a workout
 * of their own (a cycle waiting for review, a draft, an old plan that cannot be
 * started) keep the plain "Today"; their card says the rest.
 */
export function todayTitleFor({
  card,
  session,
}: {
  card: TodayCard;
  /**
   * The workout under way, by the name of the plan day it follows, and whether
   * it has been open long enough to call it unfinished; null when none is.
   */
  session: { name: string | null; forgotten: boolean } | null;
}): string {
  if (session !== null) {
    // Left open overnight it is not "in progress", as its card says too.
    return (
      named(session.name) ??
      (session.forgotten ? "Unfinished workout" : "Workout in progress")
    );
  }

  switch (card.kind) {
    case "start":
    case "done":
    case "moved-done":
      return workoutName(card.plan.name);
    case "rest":
      return "Rest day";
    case "catch-up":
      return card.plan.isRest ? "Rest day" : workoutName(card.plan.name);
    case "stale-day":
      return card.startable ? workoutName(card.plan.name) : "Today";
    case "upcoming":
      return upcomingTitle(card);
    case "none":
      return "Nothing planned today";
    case "ended-cycle":
    case "draft":
      return "Today";
  }
}

/** "Your first cycle starts Mon, Sep 7": a plan whose first day is still ahead. */
export function upcomingTitle(card: Extract<TodayCard, { kind: "upcoming" }>): string {
  return `Your ${card.followsEarlier ? "new plan" : "first cycle"} starts ${dayDate(card.startsOn, 0)}`;
}

/** A plan day's name as Today shows it, in its title and on its card alike. */
export function workoutName(name: string | null): string {
  return named(name) ?? "Today’s workout";
}

/** A name worth showing: a blank one would leave the title empty. */
function named(name: string | null): string | null {
  const trimmed = name?.trim() ?? "";
  return trimmed === "" ? null : trimmed;
}
