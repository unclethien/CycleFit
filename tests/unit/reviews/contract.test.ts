import { describe, expect, it } from "vitest";
import { uuidv7 } from "uuidv7";

import {
  ALLOWED_ACTION_KINDS,
  ALLOWED_ACTION_SCOPES,
  REASON_CODES,
  REVIEW_METRICS_SCHEMA_VERSION,
  allowedActionViewSchema,
  cycleReviewViewSchema,
  inspirationProposalSchema,
  reasonCodeSchema,
  reviewEligibilitySchema,
  reviewMetricsSchema,
  type CycleReviewView,
  type ReviewMetrics,
} from "@/lib/reviews/contract";
import { allowedActionKind, allowedActionScope } from "@/server/db/schema/reviews";

/**
 * The review contract, checked without a database.
 *
 * Two jobs. The versioned envelope has to round-trip the whole document a
 * review is stored as, and it has to refuse an envelope from another version
 * rather than parse half of it — a metric read out of a shape it was not
 * written in is a wrong number on screen, which is worse than no review.
 *
 * The second job is drift. The action vocabulary is a Postgres enum, a tuple in
 * a browser-bundled module, and thirteen names in PRODUCT_SPEC §16. The client
 * module cannot import the Postgres enum (that would pull Drizzle into the
 * bundle), so nothing but this file stops the two lists separating, and an
 * action the contract accepts but the enum rejects is a review that fails to
 * save after every number in it has already been computed.
 */

const EXERCISE_ID = uuidv7();

const metrics: ReviewMetrics = {
  schemaVersion: REVIEW_METRICS_SCHEMA_VERSION,
  window: { startsOn: "2026-08-24", endsOn: "2026-09-06", timeZone: "America/Chicago" },
  scheduledWorkouts: 6,
  completedWorkouts: 5,
  abandonedWorkouts: 1,
  plannedSets: 54,
  completedSets: 48,
  // Six of the fortnight's sets were set aside by a shorter version, so the
  // original ask is larger than the one the sessions scored against.
  originalPlannedSets: 60,
  deferredSets: 6,
  exercises: [
    {
      exerciseId: EXERCISE_ID,
      name: "Back Squat",
      modality: "weight_reps",
      // A loaded bilateral pattern, so the refresh classifier will never offer
      // to rotate it however long it has been in the plan.
      role: "compound",
      tenureCycles: 4,
      skippedSessions: 0,
      disliked: false,
      favorite: true,
      interestScore: null,
      sessions: 5,
      plannedSets: 15,
      completedSets: 14,
      status: "up",
      stallCount: 0,
      trend: { metric: "e1rm", first: 92.5, last: 98, unit: "kg" },
      avgRir: 1.5,
      painSessions: 0,
      why: ["Every set hit — add {0} {1}.", 2.5, "kg"],
    },
    {
      exerciseId: uuidv7(),
      name: "Plank",
      modality: "time",
      role: "accessory",
      tenureCycles: 2,
      skippedSessions: 1,
      disliked: true,
      favorite: false,
      interestScore: 0.75,
      sessions: 2,
      plannedSets: 6,
      completedSets: 4,
      originalPlannedSets: 12,
      deferredSets: 6,
      status: "pain",
      stallCount: 2,
      trend: { metric: null, first: null, last: null, unit: null },
      avgRir: null,
      painSessions: 2,
      why: null,
    },
  ],
  stalls: [EXERCISE_ID],
  painExercises: [EXERCISE_ID],
  records: 2,
  missingData: ["effort", "checkins"],
};

const view: CycleReviewView = {
  id: uuidv7(),
  cycleId: uuidv7(),
  computedAt: "2026-09-07T14:05:00.000Z",
  schemaVersion: REVIEW_METRICS_SCHEMA_VERSION,
  adherencePct: 83.33,
  setCompletionPct: 88.89,
  metrics,
  actions: [
    {
      id: uuidv7(),
      action: "increase_weight",
      scope: "exercise",
      exerciseId: EXERCISE_ID,
      workoutDayId: null,
      current: { loadKg: 95 },
      proposed: { loadKg: 97.5 },
      reasonCode: "every_set_hit",
      explanation: "Every set hit its target, so the load goes up 2.5 kg.",
      blocked: false,
      blockingReasons: [],
    },
    {
      id: uuidv7(),
      action: "introduce_inspiration_exercise",
      scope: "cycle",
      exerciseId: null,
      workoutDayId: null,
      current: null,
      proposed: null,
      reasonCode: "inspiration_pipeline_absent",
      explanation: "Suggested exercises are not available yet.",
      blocked: true,
      blockingReasons: [
        {
          reasonCode: "inspiration_pipeline_absent",
          explanation: "Nothing feeds the inspiration inbox yet.",
        },
      ],
    },
  ],
  stale: false,
};

describe("the review metrics envelope", () => {
  it("parses a full document, including a null trend and a template why", () => {
    expect(reviewMetricsSchema.parse(metrics)).toEqual(metrics);
  });

  it("refuses an envelope written by another version", () => {
    // One is the version stored before the refresh signals existed, and
    // refusing it is the point: a review missing six fields is recomputed
    // rather than read with the gaps filled in by whatever the reader assumes.
    expect(
      reviewMetricsSchema.safeParse({ ...metrics, schemaVersion: 1 }).success,
    ).toBe(false);
    expect(
      reviewMetricsSchema.safeParse({ ...metrics, schemaVersion: 0 }).success,
    ).toBe(false);
    // And the one stored before a workout could be shortened on purpose.
    expect(
      reviewMetricsSchema.safeParse({ ...metrics, schemaVersion: 3 }).success,
    ).toBe(false);
  });

  it("reads a cycle that deferred nothing without those counts", () => {
    const {
      originalPlannedSets: _original,
      deferredSets: _deferred,
      ...untrimmed
    } = metrics;

    expect(reviewMetricsSchema.parse(untrimmed)).toEqual(untrimmed);
  });

  it("refuses a metric it does not know", () => {
    // Growth is a schema change and a version bump, never a stray key that the
    // reader silently ignores.
    expect(reviewMetricsSchema.safeParse({ ...metrics, boredomScore: 3 }).success).toBe(
      false,
    );
  });

  it("refuses a why with no template to fill", () => {
    const [exercise] = metrics.exercises;
    if (!exercise) throw new Error("fixture carries no exercises");

    expect(
      reviewMetricsSchema.safeParse({
        ...metrics,
        exercises: [{ ...exercise, why: [2.5, "kg"] }],
      }).success,
    ).toBe(false);
  });
});

describe("the review view", () => {
  it("parses a review with its actions, blocked and unblocked", () => {
    expect(cycleReviewViewSchema.parse(view)).toEqual(view);
  });

  it("refuses a percentage outside 0-100 and an unknown reason code", () => {
    expect(
      cycleReviewViewSchema.safeParse({ ...view, adherencePct: 101 }).success,
    ).toBe(false);
    const [action] = view.actions;
    if (!action) throw new Error("fixture carries no actions");
    expect(
      allowedActionViewSchema.safeParse({ ...action, reasonCode: "felt_good" }).success,
    ).toBe(false);
  });

  it("accepts each of the four eligibility answers and nothing else", () => {
    expect(
      reviewEligibilitySchema.parse({
        status: "open",
        endsOn: "2026-09-06",
        today: "2026-09-01",
      }).status,
    ).toBe("open");
    expect(reviewEligibilitySchema.parse({ status: "ended" }).status).toBe("ended");
    expect(
      reviewEligibilitySchema.parse({
        status: "reviewed",
        reviewId: view.id,
        stale: true,
      }).status,
    ).toBe("reviewed");
    expect(reviewEligibilitySchema.parse({ status: "archived" }).status).toBe(
      "archived",
    );
    expect(reviewEligibilitySchema.safeParse({ status: "pending" }).success).toBe(
      false,
    );
  });
});

describe("the action and reason vocabularies", () => {
  it("names exactly the fourteen actions the database enum accepts", () => {
    expect([...ALLOWED_ACTION_KINDS]).toEqual([...allowedActionKind.enumValues]);
    expect(ALLOWED_ACTION_KINDS).toHaveLength(14);
  });

  it("names exactly the scopes the database enum accepts", () => {
    expect([...ALLOWED_ACTION_SCOPES]).toEqual([...allowedActionScope.enumValues]);
  });

  it("lists every reason code once", () => {
    // A duplicate would make the copy table's exhaustiveness check pass while
    // one of the two codes still had no sentence behind it.
    expect(new Set(REASON_CODES).size).toBe(REASON_CODES.length);
  });

  it("accepts every reason code it declares and refuses anything else", () => {
    for (const code of REASON_CODES) {
      expect(reasonCodeSchema.parse(code)).toBe(code);
    }
    expect(reasonCodeSchema.safeParse("progression_on").success).toBe(false);
  });

  it("still reads the code stored reviews were written with", () => {
    // Reviews computed before the inspiration inbox fed this action carry
    // `inspiration_pipeline_absent`, and they have to keep opening.
    expect(reasonCodeSchema.parse("inspiration_pipeline_absent")).toBe(
      "inspiration_pipeline_absent",
    );
    expect(
      cycleReviewViewSchema.safeParse({
        ...view,
        actions: view.actions.map((action) =>
          action.action === "introduce_inspiration_exercise"
            ? { ...action, reasonCode: "inspiration_pipeline_absent" }
            : action,
        ),
      }).success,
    ).toBe(true);
  });
});

describe("the inspiration offer", () => {
  const offer = {
    exercises: [
      { exerciseId: EXERCISE_ID, name: "Sled Push", sets: 2, repMin: 8, repMax: 12 },
    ],
  };

  it("round-trips the payload an unblocked inspiration action proposes", () => {
    expect(inspirationProposalSchema.parse(offer)).toEqual(offer);
    // The action itself keeps `proposed` unknown, so the offer has to prove
    // itself on the way back out of the stored review.
    expect(
      allowedActionViewSchema.safeParse({
        id: uuidv7(),
        action: "introduce_inspiration_exercise",
        scope: "cycle",
        exerciseId: null,
        workoutDayId: null,
        current: null,
        proposed: offer,
        reasonCode: "inspiration_available",
        explanation: "You have 1 exercise approved in your inspiration inbox.",
        blocked: false,
        blockingReasons: [],
      }).success,
    ).toBe(true);
  });

  it("refuses an offer with no targets, a stray field or a fractional set", () => {
    for (const broken of [
      { exercises: [{ exerciseId: EXERCISE_ID, name: "Sled Push", sets: 2 }] },
      { exercises: [{ ...offer.exercises[0], note: "from a video" }] },
      { exercises: [{ ...offer.exercises[0], sets: 1.5 }] },
      { exercises: [{ ...offer.exercises[0], exerciseId: "sled-push" }] },
    ]) {
      expect(inspirationProposalSchema.safeParse(broken).success).toBe(false);
    }
  });
});
