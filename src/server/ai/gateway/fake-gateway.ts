import { createHash } from "node:crypto";

import {
  PLAN_DRAFT_SCHEMA_VERSION,
  type PreviousCycleExercisePrompt,
  type PreviousCyclePromptData,
  type RefreshOfferPrompt,
} from "@/domain/planning/contract";
import { mirrorWeek } from "@/domain/planning/mirror-week";
import { templateFirstCycle } from "@/domain/planning/template-first-cycle";
import { setVariantFor, variantHasField } from "@/lib/workouts/modality";
import {
  EXERCISE_MEDIA_ANALYSIS_SCHEMA_VERSION,
  type AnalyzedExercise,
} from "@/server/ai/schemas/media-analysis";
import type { AiRunWriter } from "@/server/repositories/ai-runs";

import type {
  AiFailureOutcome,
  AiGateway,
  AiResult,
  CoachProposal,
  CoachReply,
  CoachReplyInput,
  CoachReplyOptions,
  EmbeddingInput,
  EmbeddingResult,
  ExerciseMediaAnalysis,
  MediaAnalysisInput,
  PlanDraftDay,
  PlanDraftExercise,
  PlanGenerationInput,
  PlanDraftPayload,
  SummaryInput,
  WorkoutSummary,
} from "./types";

/**
 * Deterministic, network-free AiGateway.
 *
 * Bound through the gateway's test seam — CI never calls OmniRouter
 * (ARCHITECTURE.md "Testing strategy"). Determinism is the point:
 * the same input always produces the same output, so tests can assert on
 * results without fixtures drifting.
 *
 * It only ever selects from the `allowedActions` it is given, exactly as the
 * real planner must, so a caller that mishandles the allowed-action contract
 * fails against the fake rather than surfacing first in production.
 *
 * A first cycle is delegated to `templateFirstCycle` rather than improvised
 * here. That is not a shortcut: the template is the deterministic planner the
 * app falls back to in production, so the fake returns exactly what a real
 * outage would, and every test of the onboarding journey is a test of the
 * fallback too. Improvising a second first-cycle shape would give the tests a
 * plan no user will ever see.
 */

/**
 * Ways the fake can be told to misbehave, so a caller's failure handling is
 * exercised without a network mock.
 *
 * `outside_pool` is the odd one out and deliberately so: the call succeeds and
 * the JSON parses, but the plan names an exercise the user was never offered.
 * That is the failure the domain gates exist for, and it cannot be reached by
 * making the transport fail.
 */
export type FakeGatewayFault =
  | "zod"
  | "timeout"
  | "error"
  | "outside_pool"
  /**
   * The coach's counterpart of `outside_pool`: a well-formed reply proposing
   * an action nobody offered. The conversation service, not the schema, has to
   * refuse it, and this is how a test reaches that check without a network.
   */
  | "forged_action"
  /**
   * A plan that cites a real action and then asks for more than the action
   * allows — one extra set. The schema accepts it and only the progression cap
   * gate refuses it, which is the check this fault exists to reach.
   */
  | "over_cap"
  /**
   * A plan that adds an inspiration exercise nobody approved. The offer names
   * which exercise the inbox unblocked, so a row citing that offer for a
   * different exercise is the forgery gate 13 exists to catch.
   */
  | "forged_inspiration"
  /**
   * A plan that takes a refresh offer's action id and puts an exercise from no
   * offer at all on the row. The candidates were ranked for the exercise being
   * replaced, so citing the offer for something else is a forgery, and gate 13
   * is the only thing that can see it.
   */
  | "forged_refresh"
  /**
   * A plan that leaves every refresh offer alone. Not a fault in the sense of
   * being wrong — declining a swap is a legal answer, and the gates must accept
   * it — but it is a shaped output, so it travels with the others.
   */
  | "refresh_declined"
  /**
   * A first cycle whose training days hold only their first two exercises: a
   * valid plan that is far short of the user's minutes, which the server tops
   * up before the gates rather than discarding.
   */
  | "short_days"
  /**
   * An analysis that saw no exercise at all. A valid answer, and the one the
   * ingestion service turns into a review with no candidates, so it is an
   * output fault rather than a failure.
   */
  | "empty_analysis";

/**
 * The faults that shape the answer rather than failing the call: the JSON
 * parses and the transport succeeded, so only a domain gate can catch them.
 */
type FakeGatewayOutputFault =
  | "outside_pool"
  | "forged_action"
  | "over_cap"
  | "forged_inspiration"
  | "forged_refresh"
  | "refresh_declined"
  | "short_days"
  | "empty_analysis";

type FakeGatewayTransportFault = Exclude<FakeGatewayFault, FakeGatewayOutputFault>;

const OUTPUT_FAULTS = [
  "outside_pool",
  "forged_action",
  "over_cap",
  "forged_inspiration",
  "forged_refresh",
  "refresh_declined",
  "short_days",
  "empty_analysis",
] as const satisfies readonly FakeGatewayOutputFault[];

function isTransportFault(fault: FakeGatewayFault): fault is FakeGatewayTransportFault {
  return !OUTPUT_FAULTS.some((output) => output === fault);
}

export type FakeGatewayOptions = {
  /**
   * Records the attempt exactly as a real gateway does. Left out in unit tests,
   * where the fake must stay IO-free; bound to the repository in integration
   * tests, so "every attempt is one `ai_runs` row" holds for both bindings.
   */
  runs?: AiRunWriter;
  failWith?: FakeGatewayFault;
};

const FAILURE_OUTCOME = {
  zod: "failed_validation",
  timeout: "timeout",
  error: "failed_error",
} as const satisfies Record<FakeGatewayTransportFault, AiFailureOutcome>;

/**
 * A well-formed uuid belonging to no exercise. Parses, then fails the gate that
 * checks the pool — which is the whole point of it.
 */
const PHANTOM_EXERCISE_ID = "00000000-0000-4000-8000-0000feed0000";

/** Stable pseudo-random in [0,1) derived from a seed string. */
function seededUnit(seed: string): number {
  const digest = createHash("sha256").update(seed).digest();
  return digest.readUInt32BE(0) / 0xff_ff_ff_ff;
}

function fakeRunId(kind: string, seed: string): string {
  // Shaped like the ai_runs UUID a real call would record, without pretending
  // to be a v7 — the fake writes no row unless it was given a writer.
  return `fake-${kind}-${createHash("sha256").update(seed).digest("hex").slice(0, 12)}`;
}

function ok<T>(data: T, runId: string): AiResult<T> {
  return { outcome: "ok", data, runId, resolvedModel: null, repaired: false };
}

/** The plan as the requested fault leaves it; untouched when there is none. */
function misbehaved(
  plan: PlanDraftPayload,
  fault: FakeGatewayFault | undefined,
): PlanDraftPayload {
  if (fault === "outside_pool") return withPhantomExercise(plan);
  if (fault === "over_cap") return withExtraSet(plan);
  if (fault === "short_days") return withShortDays(plan);
  return plan;
}

/** The same plan, with one exercise swapped for one nobody was offered. */
function withPhantomExercise(plan: PlanDraftPayload): PlanDraftPayload {
  let swapped = false;

  return {
    ...plan,
    days: plan.days.map((day) => {
      if (swapped || day.exercises.length === 0) return day;
      swapped = true;

      return {
        ...day,
        exercises: day.exercises.map((exercise, index) =>
          index === 0 ? { ...exercise, exerciseId: PHANTOM_EXERCISE_ID } : exercise,
        ),
      };
    }),
  };
}

/**
 * The same plan, asking for one more set than its action allows.
 *
 * The first row that cites an action, because that is the row a gate can
 * compare with something: a set added to a row with no action would only fail
 * the substitution rule, which is a different check.
 */
function withExtraSet(plan: PlanDraftPayload): PlanDraftPayload {
  let bumped = false;

  return {
    ...plan,
    days: plan.days.map((day) => {
      if (bumped) return day;

      const target = day.exercises.findIndex(
        (exercise) => exercise.allowedActionId !== null,
      );
      if (target === -1) return day;
      bumped = true;

      return {
        ...day,
        exercises: day.exercises.map((exercise, index) =>
          index === target ? { ...exercise, sets: exercise.sets + 1 } : exercise,
        ),
      };
    }),
  };
}

/** The same plan with each training day cut to its first two rows and no groups. */
function withShortDays(plan: PlanDraftPayload): PlanDraftPayload {
  return {
    ...plan,
    days: plan.days.map((day) =>
      day.isRest
        ? day
        : {
            ...day,
            groups: [],
            exercises: day.exercises
              .slice(0, 2)
              .map((exercise) => ({ ...exercise, groupId: null })),
          },
    ),
  };
}

const CYCLE_DAYS = 14;

export class FakeGateway implements AiGateway {
  constructor(private readonly options: FakeGatewayOptions = {}) {}

  async generateWorkoutPlan(
    input: PlanGenerationInput,
  ): Promise<AiResult<PlanDraftPayload>> {
    const seed = `${input.userId}:${input.cycleReviewId ?? "first"}`;
    const startedAt = Date.now();

    const runId =
      (await this.options.runs?.startRun({
        userId: input.userId,
        task: "plan_generation",
        requestedModel: "planner",
        schemaVersion: PLAN_DRAFT_SCHEMA_VERSION,
        exclusive: true,
        requestId: input.requestId,
      })) ?? fakeRunId("plan", seed);

    const fault = this.options.failWith;

    if (fault !== undefined && isTransportFault(fault)) {
      const outcome = FAILURE_OUTCOME[fault];
      await this.finish(runId, outcome, startedAt, outcome === "failed_validation");

      return { outcome, data: null, runId, resolvedModel: null, repaired: false };
    }

    const plan =
      input.cycleReviewId === null
        ? templateFirstCycle(
            input.profile,
            input.candidates,
            input.startsOn,
            input.dayCount,
          )
        : adaptedCycle(input, fault ?? null);

    await this.finish(runId, "ok", startedAt, false);

    return ok(misbehaved(plan, fault), runId);
  }

  /**
   * A coach turn with no model: the same context the real prompt would carry,
   * read back as fixed sentences, and a proposal chosen by keyword from the
   * offers — never from anywhere else. Deterministic for the same input.
   */
  async coachReply(
    input: CoachReplyInput,
    options: CoachReplyOptions = {},
  ): Promise<AiResult<CoachReply>> {
    const seed = `${input.userId}:${input.message}`;
    const startedAt = Date.now();

    const runId =
      (await this.options.runs?.startRun({
        userId: input.userId,
        task: "coach_conversation",
        requestedModel: "fast",
        schemaVersion: 1,
      })) ?? fakeRunId("coach", seed);

    const fault = this.options.failWith;

    if (fault !== undefined && isTransportFault(fault)) {
      const outcome = FAILURE_OUTCOME[fault];
      await this.finish(runId, outcome, startedAt, outcome === "failed_validation");

      return { outcome, data: null, runId, resolvedModel: null, repaired: false };
    }

    if (options.signal?.aborted) {
      await this.finish(runId, "failed_error", startedAt, false);
      return {
        outcome: "failed_error",
        data: null,
        runId,
        resolvedModel: null,
        repaired: false,
      };
    }

    const reply = fakeCoachReply(input, fault === "forged_action");
    await this.finish(runId, "ok", startedAt, false);

    return ok(reply, runId);
  }

  private async finish(
    runId: string,
    outcome: "ok" | AiFailureOutcome,
    startedAt: number,
    invalidOutput: boolean,
  ): Promise<void> {
    await this.options.runs?.finishRun(runId, {
      status: outcome === "ok" ? "succeeded" : outcome,
      latencyMs: Date.now() - startedAt,
      validationErrorCount: invalidOutput ? 1 : 0,
    });
  }

  /**
   * An analysis with no model: the user's own title read back as the exercise
   * they filmed, or a fixed squat when they typed nothing.
   *
   * Title-driven on purpose. With AI off the user names the exercise by hand
   * and the matching ladder takes it from there, so a fake that always said
   * "Barbell Back Squat" would make every AI-on journey test the one name that
   * happens to be in the seed catalog. Taking the title means a journey can
   * decide what the clip shows by typing it, and the ladder is then exercised
   * against a name the test chose.
   */
  async analyzeExerciseMedia(
    input: MediaAnalysisInput,
  ): Promise<AiResult<ExerciseMediaAnalysis>> {
    const seed = `${input.inspirationId}:${input.title ?? ""}`;
    const startedAt = Date.now();

    const runId =
      (await this.options.runs?.startRun({
        userId: input.userId,
        task: "media_analysis",
        requestedModel: "video",
        schemaVersion: EXERCISE_MEDIA_ANALYSIS_SCHEMA_VERSION,
      })) ?? fakeRunId("media", seed);

    const fault = this.options.failWith;

    if (fault !== undefined && isTransportFault(fault)) {
      const outcome = FAILURE_OUTCOME[fault];
      await this.finish(runId, outcome, startedAt, outcome === "failed_validation");

      return { outcome, data: null, runId, resolvedModel: null, repaired: false };
    }

    const exercises = fault === "empty_analysis" ? [] : [fakeAnalyzedExercise(input)];

    await this.finish(runId, "ok", startedAt, false);

    return ok(
      {
        schemaVersion: EXERCISE_MEDIA_ANALYSIS_SCHEMA_VERSION,
        exercises,
        notes:
          exercises.length === 0
            ? "FakeGateway analysis — nothing in these frames looks like an exercise."
            : "FakeGateway analysis — deterministic, no model was called.",
      },
      runId,
    );
  }

  async summarizeWorkout(input: SummaryInput): Promise<AiResult<WorkoutSummary>> {
    return ok(
      {
        headline: "Session logged",
        body: "FakeGateway summary — deterministic placeholder text.",
      },
      fakeRunId("summary", input.workoutSessionId),
    );
  }

  async createEmbeddings(input: EmbeddingInput): Promise<AiResult<EmbeddingResult>> {
    // A small fixed dimension keeps tests fast. Real vectors are sized from a
    // live probe of the embedding endpoint before the Phase 2 migration
    // (DATA_MODEL.md `exercise_embeddings`), so nothing may assume this number.
    const dimensions = 8;

    const embeddings = input.texts.map((text) =>
      Array.from({ length: dimensions }, (_, axis) => {
        const value = seededUnit(`${text}:${axis}`);
        return Number((value * 2 - 1).toFixed(6));
      }),
    );

    return ok(
      { embeddings, model: "fake-embedding-v1", dimensions },
      fakeRunId("embedding", input.texts.join("|")),
    );
  }
}

/**
 * A later cycle: there is history behind it, so every exercise cites one of the
 * engine's allowed actions and nothing is invented.
 *
 * With the previous cycle in hand the fake plans the way the real planner is
 * asked to: the week it was shown, day for day, each exercise taking the first
 * action it was offered, repeated onto the fortnight afterwards. Without it — a
 * caller that assembled only the action list — the actions are dealt
 * round-robin across an invented split, which is all a test of the
 * allowed-action contract needs.
 */
function adaptedCycle(
  input: PlanGenerationInput,
  fault: FakeGatewayFault | null,
): PlanDraftPayload {
  if (input.review !== undefined) {
    /*
     * The review shows one folded week, so the fake answers one week and
     * repeats it — the same two steps the real gateway takes around a model.
     * The offers are taken on the week, before the repeat, so an exercise
     * added once is added once per week rather than once per fortnight.
     */
    return mirrorWeek(
      withRefreshRows(
        withInspirationRow(
          reproducedCycle(input.review.previousCycle),
          input,
          fault === "forged_inspiration",
        ),
        input,
        fault,
      ),
    );
  }

  const days: PlanDraftDay[] = [];

  for (let dayOffset = 0; dayOffset < CYCLE_DAYS; dayOffset += 1) {
    // Every third day rests, which keeps the shape realistic enough to
    // exercise rest-day handling in callers.
    const isRest = dayOffset % 3 === 2 || input.allowedActions.length === 0;

    if (isRest) {
      days.push({ dayOffset, name: "Rest", isRest: true, exercises: [] });
      continue;
    }

    // Deal the allowed actions round-robin so each one is covered and none
    // is invented.
    const perDay = Math.min(4, input.allowedActions.length);
    const exercises = Array.from({ length: perDay }, (_unused, slot) => {
      const action =
        input.allowedActions[(dayOffset * perDay + slot) % input.allowedActions.length];

      // Unreachable given the modulo, but the index signature is `T | undefined`
      // under noUncheckedIndexedAccess and narrowing beats a non-null assertion.
      if (!action) throw new Error("FakeGateway: allowed action lookup failed");

      const exercise: PlanDraftExercise = {
        exerciseId: action.exerciseId,
        allowedActionId: action.id,
        sets: 3,
        repMin: 8,
        repMax: 12,
        targetDurationSeconds: null,
        targetRir: 2,
        targetRpe: null,
        restSeconds: 120,
        progressionStrategy: "double_progression",
        sourceType: "progression",
        explanation: `Fake plan: applying "${action.description}".`,
      };

      return exercise;
    });

    days.push({
      dayOffset,
      name: `Day ${String(dayOffset + 1)}`,
      isRest: false,
      exercises,
    });
  }

  return {
    schemaVersion: PLAN_DRAFT_SCHEMA_VERSION,
    cycleTitle: "Fake adapted cycle",
    summary:
      "Generated by FakeGateway. Deterministic placeholder — no model was called.",
    warnings: [],
    days,
  };
}

/**
 * The week the review shows, one offered action at a time.
 *
 * Day for day, group for group, exercise for exercise in the order they were
 * given — seven days in, seven days out, since the block the planner reads is
 * the fortnight already folded onto its weekdays. The fake is standing in for a
 * planner whose instructions are to keep the plan and move a target only where
 * the engine says it may. Each exercise
 * takes the first action it was offered — the engine puts its progression move
 * first — and copies whatever that action proposes over the previous targets,
 * leaving alone every target the action is silent about.
 */
function reproducedCycle(previous: PreviousCyclePromptData): PlanDraftPayload {
  let applied = 0;

  const days = [...previous.days]
    .sort((a, b) => a.dayOffset - b.dayOffset)
    .map((day) => {
      const exercises = day.isRest ? [] : day.exercises.map(reproducedExercise);
      applied += exercises.filter(
        (exercise) => exercise.allowedActionId !== null,
      ).length;

      return {
        dayOffset: day.dayOffset,
        name: day.name,
        isRest: day.isRest,
        groups: day.groups,
        exercises,
      } satisfies PlanDraftDay;
    });

  return {
    schemaVersion: PLAN_DRAFT_SCHEMA_VERSION,
    cycleTitle: "Fake adapted cycle",
    summary: `Generated by FakeGateway. The same ${String(days.length)} days as last cycle's week, repeated, applying ${String(applied)} of the engine's actions.`,
    warnings: [],
    days,
  };
}

/**
 * One previous row, with the first action it was offered applied to it.
 *
 * A target the action does not propose is repeated exactly, which is what makes
 * the result something the progression cap gate can accept: every number in the
 * row came either from the action or from the cycle before it. `sourceType`
 * follows from whether anything actually moved rather than from the action's
 * name — an action that proposes the targets a row already had has changed
 * nothing, whatever it is called.
 */
function reproducedExercise(exercise: PreviousCycleExercisePrompt): PlanDraftExercise {
  const action = exercise.offeredActions[0] ?? null;
  const proposed = action?.proposed ?? null;

  const sets = Math.max(1, proposed?.sets ?? exercise.sets ?? 1);
  const repMin = proposed?.repMin ?? exercise.repMin;
  const repMax = proposed?.repMax ?? exercise.repMax;
  const targetDurationSeconds =
    proposed?.targetDurationSeconds ?? exercise.targetDurationSeconds;

  const moved =
    sets !== exercise.sets ||
    repMin !== exercise.repMin ||
    repMax !== exercise.repMax ||
    targetDurationSeconds !== exercise.targetDurationSeconds;

  return {
    groupId: exercise.groupId,
    plannedSets: null,
    exerciseId: exercise.exerciseId,
    allowedActionId: action?.id ?? null,
    sets,
    repMin,
    repMax,
    targetDurationSeconds,
    targetRir: exercise.targetRir,
    targetRpe: null,
    restSeconds: exercise.restSeconds ?? 0,
    progressionStrategy: exercise.progressionStrategy,
    sourceType: moved ? "progression" : "established",
    explanation:
      action === null
        ? "Fake plan: kept as it was."
        : `Fake plan: applying "${action.kind}".`,
  };
}

/**
 * The plan with the inbox's first offer added to the first training day.
 *
 * The review carries at most a handful of approved inspiration exercises and
 * the planner is allowed one per plan week, so the fake takes the first offer
 * and stops: adding every one of them would test the gate's week limit rather
 * than the path a user takes. `forgeInspiration` keeps the offer's action id
 * and puts a different pool exercise on the row, which is the one shape gate 13
 * has to refuse.
 */
function withInspirationRow(
  plan: PlanDraftPayload,
  input: PlanGenerationInput,
  forgeInspiration: boolean,
): PlanDraftPayload {
  const offer = input.review?.inspiration[0];

  if (offer === undefined) return plan;

  const exerciseId = forgeInspiration ? unofferedExerciseId(input) : offer.exerciseId;
  let added = false;

  return {
    ...plan,
    days: plan.days.map((day) => {
      if (added || day.isRest) return day;
      added = true;

      const row: PlanDraftExercise = {
        groupId: null,
        plannedSets: null,
        exerciseId,
        allowedActionId: offer.actionId,
        sets: offer.sets,
        repMin: offer.repMin,
        repMax: offer.repMax,
        targetDurationSeconds: null,
        targetRir: 2,
        targetRpe: null,
        restSeconds: 120,
        progressionStrategy: "double_progression",
        sourceType: "inspiration",
        explanation: `Fake plan: adding "${offer.name}" from your inbox.`,
      };

      return { ...day, exercises: [...day.exercises, row] };
    }),
  };
}

/** A pool exercise the inbox did not offer, for the forged row. */
function unofferedExerciseId(input: PlanGenerationInput): string {
  const offered = new Set(
    (input.review?.inspiration ?? []).map((offer) => offer.exerciseId),
  );

  return (
    input.candidates.find((candidate) => !offered.has(candidate.exerciseId))
      ?.exerciseId ?? PHANTOM_EXERCISE_ID
  );
}

/**
 * The plan with the review's first refresh offer taken on every day the stale
 * exercise appeared.
 *
 * One offer, for the same reason the inspiration row takes one: rotating every
 * accessory at once would test the gate's arithmetic rather than the path a
 * user walks. Every day that exercise appeared has to change — a draft that
 * keeps it while also planning its replacement is refused — so the rows are
 * rewritten where they stand, group and rest intact, which is also what makes
 * the swap read as one exercise moving rather than one added and one dropped.
 *
 * `refresh_declined` returns the plan untouched: that is the legal answer of a
 * planner that weighed the offer and kept the exercise, and the gates have to
 * accept it. `forged_refresh` keeps the offer's action id and names an exercise
 * the offer never ranked, which is the shape only the refresh gate can refuse.
 */
function withRefreshRows(
  plan: PlanDraftPayload,
  input: PlanGenerationInput,
  fault: FakeGatewayFault | null,
): PlanDraftPayload {
  const offer = input.review?.refresh[0];

  if (offer === undefined || fault === "refresh_declined") return plan;

  const candidate = offer.candidates[0];

  if (candidate === undefined) return plan;

  const exerciseId =
    fault === "forged_refresh"
      ? unrankedExerciseId(input, offer)
      : candidate.exerciseId;

  return {
    ...plan,
    days: plan.days.map((day) => ({
      ...day,
      exercises: day.exercises.map((exercise) =>
        exercise.exerciseId === offer.exerciseId
          ? {
              ...exercise,
              exerciseId,
              allowedActionId: offer.actionId,
              sets: candidate.sets,
              repMin: candidate.repMin,
              repMax: candidate.repMax,
              targetDurationSeconds: null,
              targetRir: 2,
              targetRpe: null,
              progressionStrategy: "double_progression",
              sourceType: "refresh",
              explanation: `Fake plan: rotating in "${candidate.name}" for variety.`,
            }
          : exercise,
      ),
    })),
  };
}

/**
 * An exercise this offer never ranked, for the forged refresh row.
 *
 * Another offer's candidate first, because it is the most convincing forgery
 * available: a real exercise, really ranked, really rotatable — just not for
 * this action. Falling back to the pool skips anything the fortnight already
 * carries and anything measured in seconds, so the forgery is refused for being
 * unranked rather than for duplicating a row or mismatching a modality.
 */
function unrankedExerciseId(
  input: PlanGenerationInput,
  offer: RefreshOfferPrompt,
): string {
  const ranked = new Set(offer.candidates.map((candidate) => candidate.exerciseId));
  const planned = new Set(
    (input.review?.previousCycle.days ?? []).flatMap((day) =>
      day.exercises.map((exercise) => exercise.exerciseId),
    ),
  );

  return (
    (input.review?.refresh ?? [])
      .flatMap((other) => other.candidates)
      .find((other) => !ranked.has(other.exerciseId))?.exerciseId ??
    input.candidates.find(
      (pool) =>
        !ranked.has(pool.exerciseId) &&
        !planned.has(pool.exerciseId) &&
        variantHasField(setVariantFor({ modality: pool.modality }), "reps"),
    )?.exerciseId ??
    PHANTOM_EXERCISE_ID
  );
}

/** The analysis the fake reports for one entry: the user's title, or a squat. */
function fakeAnalyzedExercise(input: MediaAnalysisInput): AnalyzedExercise {
  const title = input.title?.trim() ?? "";
  const segment =
    input.media.kind === "image"
      ? null
      : { startSeconds: 0, endSeconds: Math.max(0, input.media.durationSeconds ?? 12) };

  if (title !== "") {
    return {
      proposedName: title,
      movementPatternRaw: null,
      primaryMusclesRaw: ["quadriceps"],
      secondaryMusclesRaw: [],
      equipmentRaw: ["bodyweight"],
      benefits: [],
      suggestedRepMin: 8,
      suggestedRepMax: 12,
      confidence: 0.9,
      segment,
    };
  }

  return {
    proposedName: "Barbell Back Squat",
    movementPatternRaw: "squat",
    primaryMusclesRaw: ["quadriceps", "glutes"],
    secondaryMusclesRaw: ["hamstrings"],
    equipmentRaw: ["barbell"],
    benefits: ["Builds lower-body strength."],
    suggestedRepMin: 5,
    suggestedRepMax: 8,
    // Deterministic per entry, so the same media always reads back the same
    // confidence and a test can assert on it.
    confidence: Number((0.5 + seededUnit(input.inspirationId) / 2).toFixed(2)),
    segment,
  };
}

/** Words that make the fake coach judge a message not to be about training. */
const OFF_TOPIC_MARKERS = /\b(homework|essay|poem|javascript)\b/;

/** A proposal id that parses and names nothing the server offered. */
const FORGED_OPTION_ID = "forged-option-0000";

function fakeCoachReply(input: CoachReplyInput, forge: boolean): CoachReply {
  const { context, offers } = input;
  const asked = input.message.toLowerCase();

  const restOffer = offers.find((offer) => offer.kind === "rest_today");
  const resetOffer = offers.find((offer) => offer.kind === "reset_plan");
  const swapOffer = offers.find((offer) => offer.kind === "swap_days");
  const catchUpOffer = offers.find((offer) => offer.kind === "catch_up_day");
  const optionMatch = /option ([a-z0-9-]+)/i.exec(input.message);
  /*
   * A swap is asked for by naming its two dates.
   *
   * The dates are read off the message and then looked up in the offer, rather
   * than picked from the offer directly: the property under test is that a pair
   * the server never offered is refused, and a fake that could only ever name
   * offered dates could not produce that case at all.
   */
  const askedDates = [...input.message.matchAll(/\d{4}-\d{2}-\d{2}/g)].map(
    (match) => match[0],
  );

  let proposal: CoachProposal | null = null;
  let proposalReason: string | null = null;
  let unsupportedRequest: string | null = null;

  if (forge) {
    proposal = { kind: "apply_target_option", optionId: FORGED_OPTION_ID };
    proposalReason = "Fake coach: proposing an option that was never offered.";
  } else if (optionMatch) {
    const wanted = optionMatch[1] ?? "";
    const offered = offers.find(
      (offer) => offer.kind === "target_option" && offer.optionId === wanted,
    );
    if (offered) {
      proposal = { kind: "apply_target_option", optionId: wanted };
      proposalReason = "You asked for this option and the app offers it.";
    } else {
      unsupportedRequest = "That option is not one the app offered.";
    }
  } else if (/\brest\b/.test(asked) && restOffer?.kind === "rest_today") {
    if (restOffer.available) {
      proposal = { kind: "rest_today" };
      proposalReason = "Bringing the next rest day forward keeps every workout.";
    } else {
      unsupportedRequest = restOffer.reason ?? "Today cannot become a rest day.";
    }
  } else if (
    /\b(reset|start over)\b/.test(asked) &&
    resetOffer?.kind === "reset_plan"
  ) {
    if (resetOffer.available) {
      // The first listed day is the soonest one the app allows, so a plan
      // reset after training today still carries a day it can start on.
      const startsOn = resetOffer.startDates?.[0];
      proposal =
        startsOn === undefined
          ? { kind: "reset_plan" }
          : { kind: "reset_plan", startsOn };
      proposalReason = "A reset keeps your history and plans a fresh fortnight.";
    } else {
      unsupportedRequest = resetOffer.reason ?? "This plan cannot be reset.";
    }
  } else if (/\bswap\b/.test(asked) && swapOffer?.kind === "swap_days") {
    const [firstDate, secondDate] = askedDates;
    if (!swapOffer.available) {
      unsupportedRequest = swapOffer.reason ?? "These days cannot be exchanged.";
    } else if (firstDate === undefined || secondDate === undefined) {
      // A weekday names two dates in a fortnight; the coach asks rather than
      // guessing which one was meant.
      unsupportedRequest =
        "Name the two exact dates you want to exchange, and I will propose that swap.";
    } else {
      proposal = { kind: "swap_days", firstDate, secondDate };
      proposalReason = `Exchanging ${firstDate} and ${secondDate}. Those two dates trade places and nothing else moves.`;
    }
  } else if (
    /\b(skipped|missed)\b/.test(asked) &&
    catchUpOffer?.kind === "catch_up_day"
  ) {
    // The most recent skipped workout, which is what "yesterday" means; the
    // server then works the slide out and the user reviews it.
    const missed = catchUpOffer.missed[0];
    if (!catchUpOffer.available || missed === undefined) {
      unsupportedRequest =
        catchUpOffer.reason ?? "No skipped workout can be moved to today right now.";
    } else {
      proposal = { kind: "catch_up_day", missedDate: missed.date };
      proposalReason = `Doing ${missed.date}'s workout today. The days after it move one day later, up to your next rest day.`;
    }
  } else if (/\b(days? a week|days? per week|frequency)\b/.test(asked)) {
    unsupportedRequest =
      "Changing weekly frequency needs a new plan; reset and plan again.";
  }

  const today = context.cycle?.days.find((day) => day.date === context.today);
  const plan =
    context.cycle === null
      ? "You have no active plan right now."
      : today === undefined
        ? "Today is outside your current plan."
        : today.isRest
          ? "Today is a rest day in your plan."
          : `Today's workout has ${String(today.exercises.length)} exercises.`;
  const completed = context.history.reduce(
    (sum, entry) => sum + entry.completedSessions,
    0,
  );
  const logged =
    completed === 0
      ? "There are no completed workouts recorded yet, so there is nothing to progress from."
      : `The log has ${String(completed)} completed workouts across ${String(
          context.history.filter((entry) => entry.completedSessions > 0).length,
        )} exercises.`;

  return {
    reply: [
      plan,
      logged,
      "FakeGateway reply: deterministic placeholder text, no model was called.",
    ].join(" "),
    // Off-topic is judged here and nowhere else, and it leaves the proposal
    // above in place: whether the server drops what an off-topic answer
    // proposed is the property its tests are after.
    onTopic: !OFF_TOPIC_MARKERS.test(asked),
    proposal,
    proposalReason,
    unsupportedRequest,
  };
}
