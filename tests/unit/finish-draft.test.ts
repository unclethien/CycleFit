import { describe, expect, it } from "vitest";

import {
  cardioRow,
  isCardioBlockRow,
  LOW_IMPACT_CARDIO_EXPLANATION,
} from "@/domain/planning/cardio-block";
import {
  PLAN_DRAFT_SCHEMA_VERSION,
  type PlanCandidate,
  type PlanDraftDay,
  type PlanDraftExercise,
  type PlanDraftPayload,
  type PlannerProfile,
} from "@/domain/planning/contract";
import { cardioReserveMinutes } from "@/domain/planning/day-kind";
import { estimateDayMinutes } from "@/domain/planning/estimate-duration";
import {
  budgetCeilingMinutes,
  budgetFloorMinutes,
  isShortfallWarning,
  timedDay,
} from "@/domain/planning/fill-to-budget";
import { finishDraft, withGateWarnings } from "@/domain/planning/finish-draft";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function candidate(
  n: number,
  patternSlug: string,
  overrides: Partial<PlanCandidate> = {},
): PlanCandidate {
  return {
    exerciseId: id(n),
    name: `${patternSlug} ${String(n)}`,
    modality: "strength",
    laterality: "bilateral",
    difficulty: "beginner",
    patternSlug,
    equipmentSlug: "barbell",
    ...overrides,
  };
}

const PRESS = candidate(1, "horizontal-push");
const ROW = candidate(2, "horizontal-pull");
const SQUAT = candidate(3, "knee-dominant");
const TREADMILL = candidate(10, "locomotion", {
  modality: "cardio",
  name: "Treadmill Walk",
  equipmentSlug: "treadmill",
});

const INCLINE_WALK = candidate(11, "locomotion", {
  modality: "cardio",
  name: "Incline Treadmill Walk (12-3-30)",
  equipmentSlug: "treadmill",
});

/**
 * One lift per bucket: nothing to add, so a filled day stays short and says so.
 * Two treadmill rows: the plain walk for most days, the incline walk for legs.
 */
const THIN_POOL = [PRESS, ROW, SQUAT, TREADMILL, INCLINE_WALK];

const PROFILE: PlannerProfile = {
  goal: "Build strength",
  experience: "intermediate",
  availableDays: [1, 3, 5],
  maxWorkoutMinutes: 90,
  effortScale: "rir",
  noveltyPreference: "balanced",
  unitSystem: "metric",
  restrictions: [],
  includeCardio: true,
};

function row(
  exercise: PlanCandidate,
  overrides: Partial<PlanDraftExercise> = {},
): PlanDraftExercise {
  return {
    exerciseId: exercise.exerciseId,
    allowedActionId: null,
    sets: 3,
    repMin: 10,
    repMax: 12,
    targetDurationSeconds: null,
    targetRir: 2,
    targetRpe: null,
    restSeconds: 90,
    groupId: null,
    plannedSets: null,
    progressionStrategy: "double_progression",
    sourceType: "established",
    explanation: "A row.",
    ...overrides,
  };
}

function day(
  dayOffset: number,
  name: string,
  exercises: PlanDraftExercise[],
): PlanDraftDay {
  return { dayOffset, name, isRest: exercises.length === 0, exercises };
}

/** A fortnight of the same week: Push on day 0 and 7, Pull on 2 and 9, Legs on 4 and 11. */
function fortnight(): PlanDraftDay[] {
  return Array.from({ length: 14 }, (_unused, dayOffset) => {
    switch (dayOffset % 7) {
      case 0:
        return day(dayOffset, "Push", [row(PRESS)]);
      case 2:
        return day(dayOffset, "Pull", [row(ROW)]);
      case 4:
        return day(dayOffset, "Legs", [row(SQUAT)]);
      default:
        return day(dayOffset, "Rest", []);
    }
  });
}

function draft(
  days: PlanDraftDay[] = fortnight(),
  warnings: string[] = [],
): PlanDraftPayload {
  return {
    schemaVersion: PLAN_DRAFT_SCHEMA_VERSION,
    cycleTitle: "A cycle",
    summary: "Three days a week.",
    warnings,
    days,
  };
}

const byId = new Map(THIN_POOL.map((entry) => [entry.exerciseId, entry]));
const blockRows = (value: PlanDraftDay) =>
  value.exercises.filter((exercise) =>
    isCardioBlockRow(exercise, byId.get(exercise.exerciseId)),
  );
const minutes = (value: PlanDraftDay) => estimateDayMinutes(timedDay(value, THIN_POOL));

describe("finishDraft", () => {
  it("fills the lifting to what the cardio leaves, then places the cardio after it, low-impact on legs", () => {
    const finished = finishDraft(draft(), PROFILE, THIN_POOL, 10, { fill: true });

    for (const value of finished.days.filter((entry) => !entry.isRest)) {
      const legs = value.name === "Legs";
      expect(blockRows(value)).toHaveLength(1);
      expect(value.exercises[0]?.sets).toBeGreaterThan(3);
      expect(minutes(value)).toBeLessThanOrEqual(PROFILE.maxWorkoutMinutes);
      expect(value.exercises.at(-1)).toEqual(
        legs
          ? cardioRow(INCLINE_WALK, LOW_IMPACT_CARDIO_EXPLANATION)
          : cardioRow(TREADMILL),
      );
    }
  });

  it("names the lifting's share of the session when a cardio day is still short", () => {
    const finished = finishDraft(draft(), PROFILE, THIN_POOL, 10, { fill: true });

    expect(finished.warnings).toEqual([
      expect.stringMatching(
        /^Push plans about \d+ of the 60 minutes left for lifting; add an exercise/,
      ),
      expect.stringMatching(
        /^Pull plans about \d+ of the 60 minutes left for lifting; add an exercise/,
      ),
      expect.stringMatching(
        /^Legs plans about \d+ of the 60 minutes left for lifting; add an exercise/,
      ),
    ]);
  });

  it("reports a short day once though the week repeats across the cycle", () => {
    const finished = finishDraft(draft(), PROFILE, THIN_POOL, 10, { fill: true });
    const shortfalls = finished.warnings.filter(isShortfallWarning);

    expect(shortfalls).toHaveLength(3);
    expect(new Set(shortfalls).size).toBe(shortfalls.length);
  });

  it("does not pile up warnings when a finished draft is finished again", () => {
    const once = finishDraft(draft(), PROFILE, THIN_POOL, 10, { fill: true });
    const twice = finishDraft(once, PROFILE, THIN_POOL, 10, { fill: true });

    expect(twice).toEqual(once);
    expect(twice.days.map((value) => blockRows(value).length)).toEqual(
      once.days.map((value) => blockRows(value).length),
    );
  });

  it("replaces an earlier pass's shortfall and cardio warnings and keeps the planner's own", () => {
    const stale = [
      "Push plans about 9 of your 90 minutes; add an exercise of your own to use the rest.",
      "Pull plans about 7 of the 60 minutes left for lifting; add an exercise of your own to use the rest.",
      "Cardio was left off: no cardio exercise suits your equipment.",
      "No carry exercises are available with the equipment on hand.",
    ];
    const finished = finishDraft(draft(fortnight(), stale), PROFILE, THIN_POOL, 10, {
      fill: true,
    });

    expect(finished.warnings[0]).toBe(
      "No carry exercises are available with the equipment on hand.",
    );
    expect(finished.warnings).not.toContain(stale[0]);
    expect(finished.warnings).not.toContain(stale[1]);
    expect(finished.warnings).not.toContain(stale[2]);
    expect(finished.warnings.filter(isShortfallWarning)).toHaveLength(3);
  });

  it("caps fresh warnings at the limit but never drops the planner's own", () => {
    const own = ["First of the planner's.", "Second of the planner's."];

    const capped = finishDraft(draft(fortnight(), own), PROFILE, THIN_POOL, 3, {
      fill: true,
    });
    expect(capped.warnings).toHaveLength(3);
    expect(capped.warnings.slice(0, 2)).toEqual(own);
    expect(capped.warnings[2]).toMatch(/^Push plans about/);

    const overLimit = finishDraft(draft(fortnight(), own), PROFILE, THIN_POOL, 1, {
      fill: true,
    });
    expect(overLimit.warnings).toEqual(own);
  });

  it("places the cardio without lengthening the lifting when filling is off", () => {
    const finished = finishDraft(draft(), PROFILE, THIN_POOL, 10, { fill: false });

    for (const value of finished.days.filter((entry) => !entry.isRest)) {
      expect(value.exercises[0]?.sets).toBe(3);
      expect(blockRows(value)).toHaveLength(1);
    }
    expect(finished.warnings).toEqual([]);
  });

  it("keeps a cardio swap it finds in the days it is told to look at, not the draft", () => {
    // The user swapped Push's treadmill for the incline walk last cycle; the
    // model's draft never saw the block, so it carries no cardio at all.
    const carried = fortnight().map((value) =>
      value.name === "Push"
        ? { ...value, exercises: [...value.exercises, cardioRow(INCLINE_WALK)] }
        : value,
    );
    const finished = finishDraft(draft(), PROFILE, THIN_POOL, 10, {
      fill: false,
      previous: carried,
    });
    const cardioOn = (name: string) =>
      finished.days
        .filter((value) => value.name === name)
        .flatMap((value) => blockRows(value).map((block) => block.exerciseId));

    expect(cardioOn("Push")).toEqual([
      INCLINE_WALK.exerciseId,
      INCLINE_WALK.exerciseId,
    ]);
    expect(cardioOn("Pull")).toEqual([TREADMILL.exerciseId, TREADMILL.exerciseId]);
  });

  it("takes the app's cardio back out when the toggle is turned off", () => {
    const withCardio = finishDraft(draft(), PROFILE, THIN_POOL, 10, { fill: false });
    const off = finishDraft(
      withCardio,
      { ...PROFILE, includeCardio: false },
      THIN_POOL,
      10,
      { fill: false },
    );

    expect(off.days).toEqual(fortnight());
  });

  it("replaces a short-session cardio warning rather than repeating it", () => {
    const short = { ...PROFILE, maxWorkoutMinutes: 60 };
    const once = finishDraft(draft(), short, THIN_POOL, 10, { fill: false });
    const twice = finishDraft(once, short, THIN_POOL, 10, { fill: false });

    expect(once.warnings).toEqual([
      "Cardio was left off: it needs a session of at least 75 minutes, and yours is 60.",
    ]);
    expect(twice.warnings).toEqual(once.warnings);
  });

  it("fills a day with cardio off to the whole session, not the session less the cardio", () => {
    const presses = Array.from({ length: 6 }, (_unused, n) =>
      candidate(11 + n, "horizontal-push"),
    );
    const rich = [...THIN_POOL, ...presses];
    const pushOnly = draft([
      day(
        0,
        "Push",
        [PRESS, ...presses.slice(0, 4)].map((exercise) => row(exercise)),
      ),
    ]);
    const off = finishDraft(pushOnly, { ...PROFILE, includeCardio: false }, rich, 10, {
      fill: true,
    });
    const on = finishDraft(pushOnly, PROFILE, rich, 10, { fill: true });
    const liftingMinutes = (value: PlanDraftPayload) =>
      estimateDayMinutes(
        timedDay(
          {
            exercises: (value.days[0]?.exercises ?? []).filter(
              (exercise) => exercise.exerciseId !== TREADMILL.exerciseId,
            ),
          },
          rich,
        ),
      );

    expect(liftingMinutes(off)).toBeGreaterThan(60);
    // The band is the session's, less the cardio block: 41 to 49 of 90.
    const reserve = cardioReserveMinutes(PROFILE);
    expect(liftingMinutes(on)).toBeLessThanOrEqual(
      budgetCeilingMinutes(PROFILE.maxWorkoutMinutes, reserve),
    );
    expect(liftingMinutes(on)).toBeGreaterThanOrEqual(
      budgetFloorMinutes(PROFILE.maxWorkoutMinutes, reserve),
    );
  });

  describe("a day the estimator now puts over the session, with filling off", () => {
    const presses = Array.from({ length: 10 }, (_unused, n) =>
      candidate(21 + n, "horizontal-push"),
    );
    const rich = [...THIN_POOL, ...presses];
    const noCardio = { ...PROFILE, includeCardio: false };
    const long = () =>
      draft([
        day(
          0,
          "Push",
          presses.map((exercise) => row(exercise, { sets: 4 })),
        ),
        day(1, "Rest", []),
        day(2, "Pull", [row(ROW)]),
      ]);
    const minutes = (value: PlanDraftDay, pool = rich) =>
      estimateDayMinutes(timedDay(value, pool));

    it("drops exercises from its end until it fits, and says so", () => {
      const before = long();
      expect(minutes(before.days[0]!)).toBeGreaterThan(noCardio.maxWorkoutMinutes);

      const finished = finishDraft(before, noCardio, rich, 10, { fill: false });
      const push = finished.days[0]!;

      expect(minutes(push)).toBeLessThanOrEqual(noCardio.maxWorkoutMinutes);
      expect(push.exercises.length).toBeLessThan(10);
      // From the end: what is left is the front of the day, in order.
      expect(push.exercises.map((entry) => entry.exerciseId)).toEqual(
        presses.slice(0, push.exercises.length).map((entry) => entry.exerciseId),
      );
      expect(finished.warnings).toEqual([
        `Push drops its last ${String(10 - push.exercises.length)} exercises to fit your 90 minutes.`,
      ]);
    });

    it("leaves a day that already fits exactly as it was", () => {
      const finished = finishDraft(long(), noCardio, rich, 10, { fill: false });

      expect(finished.days[2]).toEqual(long().days[2]);
      expect(finished.days[1]).toEqual(long().days[1]);
    });

    it("does not repeat the warning when the trimmed draft is finished again", () => {
      const once = finishDraft(long(), noCardio, rich, 10, { fill: false });
      const twice = finishDraft(once, noCardio, rich, 10, { fill: false });

      expect(twice).toEqual(once);
    });

    it("keeps the first exercise even when it alone is over the session", () => {
      const tiny = { ...noCardio, maxWorkoutMinutes: 5 };
      const finished = finishDraft(long(), tiny, rich, 10, { fill: false });

      expect(finished.days[0]?.exercises).toHaveLength(1);
    });

    it("does not trim a first cycle's days: its fill and gates own the budget", () => {
      const finished = finishDraft(long(), noCardio, rich, 10, { fill: true });

      expect(finished.days[0]?.exercises).toHaveLength(10);
    });
  });
});

describe("withGateWarnings", () => {
  const payload = (warnings: string[]): PlanDraftPayload => ({
    schemaVersion: PLAN_DRAFT_SCHEMA_VERSION,
    cycleTitle: "First cycle",
    summary: "Push, pull, legs.",
    warnings,
    days: [],
  });

  it("returns the very same draft when the gates said nothing new", () => {
    const draft = payload(["Take it easy."]);

    expect(withGateWarnings(draft, [], 20)).toBe(draft);
    expect(withGateWarnings(draft, ["Take it easy."], 20)).toBe(draft);
  });

  it("adds what the gates said after what the draft already carried, once", () => {
    const result = withGateWarnings(
      payload(["Take it easy."]),
      ["Push A has no triceps.", "Take it easy."],
      20,
    );

    expect(result.warnings).toEqual(["Take it easy.", "Push A has no triceps."]);
  });

  it("stops at the limit without dropping a warning the draft had", () => {
    const carried = ["one", "two", "three"];

    expect(withGateWarnings(payload(carried), ["four", "five"], 4).warnings).toEqual([
      "one",
      "two",
      "three",
      "four",
    ]);
    expect(withGateWarnings(payload(carried), ["four"], 2).warnings).toEqual(carried);
  });
});
