import { createHash } from "node:crypto";

import { PLAN_DRAFT_SCHEMA_VERSION } from "@/domain/planning/contract";
import { templateFirstCycle } from "@/domain/planning/template-first-cycle";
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
  | "forged_action";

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
} as const satisfies Record<
  Exclude<FakeGatewayFault, "outside_pool" | "forged_action">,
  AiFailureOutcome
>;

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
      })) ?? fakeRunId("plan", seed);

    const fault = this.options.failWith;

    if (fault !== undefined && fault !== "outside_pool" && fault !== "forged_action") {
      const outcome = FAILURE_OUTCOME[fault];
      await this.finish(runId, outcome, startedAt, outcome === "failed_validation");

      return { outcome, data: null, runId, resolvedModel: null, repaired: false };
    }

    const plan =
      input.cycleReviewId === null
        ? templateFirstCycle(input.profile, input.candidates, input.startsOn)
        : adaptedCycle(input);

    await this.finish(runId, "ok", startedAt, false);

    return ok(fault === "outside_pool" ? withPhantomExercise(plan) : plan, runId);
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

    if (fault !== undefined && fault !== "outside_pool" && fault !== "forged_action") {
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

  async analyzeExerciseMedia(
    input: MediaAnalysisInput,
  ): Promise<AiResult<ExerciseMediaAnalysis>> {
    const confidence = 0.5 + seededUnit(input.mediaRef) / 2;

    return ok(
      {
        detected: [
          {
            name: "Barbell Back Squat",
            confidence: Number(confidence.toFixed(2)),
            startSeconds: 0,
            endSeconds: 12,
            approximateReps: 5,
          },
        ],
        notes: "FakeGateway analysis — not a real detection.",
      },
      fakeRunId("media", input.mediaRef),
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
 */
function adaptedCycle(input: PlanGenerationInput): PlanDraftPayload {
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
        targetRir: input.profile.effortScale === "rir" ? 2 : null,
        targetRpe: input.profile.effortScale === "rpe" ? 8 : null,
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

/** A proposal id that parses and names nothing the server offered. */
const FORGED_OPTION_ID = "forged-option-0000";

function fakeCoachReply(input: CoachReplyInput, forge: boolean): CoachReply {
  const { context, offers, preferences } = input;
  const asked = input.message.toLowerCase();

  const restOffer = offers.find((offer) => offer.kind === "rest_today");
  const resetOffer = offers.find((offer) => offer.kind === "reset_plan");
  const optionMatch = /option ([a-z0-9-]+)/i.exec(input.message);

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
      proposal = { kind: "reset_plan" };
      proposalReason = "A reset keeps your history and plans a fresh fortnight.";
    } else {
      unsupportedRequest = resetOffer.reason ?? "This plan cannot be reset.";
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
      `${preferences.coachName} here — an AI coach, not a clinician.`,
      plan,
      logged,
      "FakeGateway reply: deterministic placeholder text, no model was called.",
    ].join(" "),
    proposal,
    proposalReason,
    unsupportedRequest,
  };
}
