import type { Page } from "@playwright/test";

/**
 * Onboarding, answered group by group, in the order the screen asks.
 *
 * Ten journeys have to onboard before they have anything to test, and each of
 * them used to carry its own copy of the same fills. A copy per journey means
 * that any change to the screen is ten edits, and the one that gets missed
 * fails as a timeout on a button rather than as the change that caused it.
 *
 * These helpers own the fills and nothing else. Every journey keeps its own
 * `onboard`: which weekdays it trains on, what it waits for after the save and
 * what it hands back are part of the journey, not of the form.
 *
 * The options are what every journey answers today. They are named rather than
 * hard-coded so a journey about one of them can state that one and leave the
 * rest at the answer the others share.
 */

/** The unit system the profile is kept in. */
export type UnitSystemChoice = "metric" | "imperial";

/** How long the user says they have been training. */
export type TrainingExperienceChoice = "beginner" | "intermediate" | "advanced";

/** How effort per set is recorded: reps in reserve, or perceived exertion. */
export type EffortScaleChoice = "rir" | "rpe";

/**
 * How much variety the user asked for, when a journey cares.
 *
 * Left at the form's own default otherwise: most journeys are not about
 * novelty, and choosing a level they never asserted would hide the default from
 * every one of them.
 */
export type NoveltyChoice = "consistent" | "balanced" | "fresh" | "experimental";

/** Units, the goal in the user's own words, and how long they have trained. */
export async function fillAboutYou(
  page: Page,
  options: {
    unitSystem?: UnitSystemChoice;
    goal?: string;
    experience?: TrainingExperienceChoice;
  } = {},
): Promise<void> {
  await page.getByTestId(`pick-unit-system-${options.unitSystem ?? "metric"}`).click();
  await page.getByTestId("goal-input").fill(options.goal ?? "Get stronger");
  await page
    .getByTestId(`experience-select-${options.experience ?? "intermediate"}`)
    .click();
}

/**
 * The week the user can train: the effort scale, the days, and how long a
 * session may run.
 *
 * `weekdays` has no default because it is the one answer the journeys disagree
 * about — a rest-day move needs a narrow set to refuse, and a plan that has to
 * start today needs today among them.
 */
export async function fillYourWeek(
  page: Page,
  options: {
    weekdays: Iterable<number>;
    effortScale?: EffortScaleChoice;
    minutes?: string;
  },
): Promise<void> {
  await page.getByTestId(`pick-effort-scale-${options.effortScale ?? "rir"}`).click();
  for (const weekday of options.weekdays) {
    await page.getByTestId(`pick-day-${String(weekday)}`).click();
  }
  await page.getByTestId("max-minutes-input-value").fill(options.minutes ?? "60");
}

/**
 * Everything in the fixture catalog.
 *
 * Every journey that plans a cycle takes the lot, so that each template slot
 * has candidates: with no equipment the first cycle is a fourteen-day rest
 * week, and a failure further along would then look like a pass.
 */
export async function fillEquipment(page: Page): Promise<void> {
  await page.getByTestId("equipment-select-all").click();
}

/**
 * The last answer and the button that writes the profile.
 *
 * Where the save lands is the caller's business: most journeys wait for the
 * first cycle it plans, and one reads back the schedule it asked for instead.
 */
export async function submitOnboarding(
  page: Page,
  options: { novelty?: NoveltyChoice } = {},
): Promise<void> {
  if (options.novelty !== undefined) {
    await page.getByTestId(`novelty-select-${options.novelty}`).click();
  }
  await page.getByTestId("save-onboarding").click();
}
