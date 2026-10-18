/**
 * The AI boundary (AI_ARCHITECTURE.md "AiGateway interface").
 *
 * Two implementations exist, selected once at boot by ENABLE_AI:
 * OmniRouterGateway, which calls the user's own router, and FakeGateway, which
 * calls nothing. Callers are application services and depend on this interface
 * only, so swapping implementations is a binding change rather than a
 * conditional threaded through every call site.
 *
 * `generateWorkoutPlan`, `coachReply` and `analyzeExerciseMedia` are
 * implemented for real; the other two roles throw until the slices that need
 * them.
 *
 * AI never touches Drizzle and never computes progression — it selects among
 * deterministic allowed-actions and writes human explanations.
 *
 * Not `server-only`: the payload types are shared with client components that
 * render a draft for review. Only the implementations are server-bound.
 */

/**
 * A caller assembled an input the gateway cannot build a prompt from. A bug on
 * the calling side, thrown rather than returned: a fallback answers a model that
 * misbehaved, not a caller that did.
 */
export class PlannerContractError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PlannerContractError";
  }
}

/**
 * Whether an error thrown by a planner call is a defect in the code rather than
 * a gateway or database fault. A fault is the model not answering and the
 * template answers in its place; a defect must surface, or it would read as a
 * model that is merely unavailable and never be fixed.
 */
export function isPlannerDefect(error: unknown): boolean {
  return (
    error instanceof PlannerContractError ||
    error instanceof TypeError ||
    error instanceof ReferenceError ||
    error instanceof RangeError
  );
}

/**
 * Every AI call returns this envelope, success or failure.
 *
 * `runId` is always present because AI_ARCHITECTURE.md requires an `ai_runs`
 * row either way — a failed call that left no trace would be invisible in the
 * run history the user reviews.
 *
 * An expected failure is a return value, not a throw. A model that timed out, a
 * response that would not parse and a provider that refused the connection are
 * all things the caller has a planned answer for — falling back to the
 * deterministic plan — and a thrown error would make that answer live in a
 * catch block that also swallows real faults.
 */
export type AiFailureOutcome = "failed_validation" | "failed_error" | "timeout";

/** Mirrors `ai_runs.status`, minus `running`: an answered call is finished. */
export type AiOutcome = "ok" | AiFailureOutcome;

type AiEnvelope = {
  /** `ai_runs.id`. Recorded on success and failure alike. */
  runId: string;
  /** What OmniRouter actually resolved the role to; null for the fake. */
  resolvedModel: string | null;
  /** True when the first response failed validation and the repair pass fixed it. */
  repaired: boolean;
};

export type AiResult<T> =
  | ({ outcome: "ok"; data: T } & AiEnvelope)
  | ({ outcome: AiFailureOutcome; data: null } & AiEnvelope);

/** Logical model roles. Resolution happens in OmniRouter, never in app code. */
export type AiModelRole = "planner" | "video" | "fast" | "embedding";

// --- planner ---------------------------------------------------------------

/**
 * The planner's shapes live in `@/domain/planning/contract` and are re-exported
 * here so the gateway keeps one contract surface.
 *
 * They are domain types, not gateway types: the candidate pool, the template
 * and the gate validator are all pure and all speak them, and none of them may
 * import from `src/server/`. A gateway that owned them would drag the whole of
 * `src/server/` into the domain's import graph.
 */
import type {
  PlanDraftPayload,
  PlanGenerationInput,
  PlannerRestriction,
} from "@/domain/planning/contract";

export type {
  AllowedAction,
  PlanCandidate,
  PlanDraftDay,
  PlanDraftExercise,
  PlanDraftPayload,
  PlanGenerationInput,
  PlannerProfile,
  PlannerRestriction,
} from "@/domain/planning/contract";

// --- video -----------------------------------------------------------------

/**
 * The analysis shape lives with the Zod schema that parses model output, for
 * the same reason the planner's lives in the domain: the type and the parser
 * must be the same statement, and a hand-written copy here would be a second
 * one that could drift.
 */
import type { ExerciseMediaAnalysis } from "@/server/ai/schemas/media-analysis";

export type {
  AnalyzedExercise,
  ExerciseMediaAnalysis,
} from "@/server/ai/schemas/media-analysis";

/**
 * One media analysis request: sampled frames, and the little the user typed.
 *
 * Frames rather than the file, because `image_url` parts are the only input
 * shape every OpenAI-compatible vision model accepts, and because the bytes of
 * a 60 MB clip have no business crossing this boundary. Sampling and probing
 * happen in `@/server/media/processing` before the call; the gateway only ever
 * sees what it will send.
 *
 * `title` and `notes` are free text the user typed and are fenced as data in
 * the prompt (docs/AI_SAFETY.md "Prompt-injection defense").
 */
export type MediaAnalysisInput = {
  userId: string;
  inspirationId: string;
  media: {
    kind: "video" | "image";
    mime: string;
    /** Null for an image, and for a clip whose duration could not be probed. */
    durationSeconds: number | null;
  };
  /** One to eight sampled frames, in time order; `atSeconds` null for a photo. */
  frames: { mime: string; base64: string; atSeconds: number | null }[];
  title: string | null;
  notes: string | null;
};

// --- fast ------------------------------------------------------------------

export type SummaryInput = {
  workoutSessionId: string;
  /** Deterministic metrics; the model writes prose, it does not compute. */
  metrics: Record<string, unknown>;
};

export type WorkoutSummary = {
  headline: string;
  body: string;
};

// --- embedding -------------------------------------------------------------

export type EmbeddingInput = {
  texts: string[];
};

export type EmbeddingResult = {
  /** Parallel to `texts`, same order. */
  embeddings: number[][];
  /** Echoed back so callers can persist it with the vector. */
  model: string;
  dimensions: number;
};

// --- coach -----------------------------------------------------------------

import type { CoachPreferences } from "@/lib/coach/preferences";
import type { CoachProposal } from "@/server/ai/schemas/coach-response";

export type { CoachProposal } from "@/server/ai/schemas/coach-response";

/**
 * One planned exercise as the coach may see it. Loads are in the user's own
 * unit; nothing here is a row, every field is named on purpose.
 */
export type CoachContextExercise = {
  plannedExerciseId: string;
  exerciseId: string;
  name: string;
  sets: number | null;
  repMin: number | null;
  repMax: number | null;
  targetLoad: number | null;
  targetDurationSeconds: number | null;
  restSeconds: number | null;
  progressionStrategy: string;
  note: string | null;
};

export type CoachContextDay = {
  dayOffset: number;
  date: string;
  name: string | null;
  isRest: boolean;
  /** The user has trained this day; its plan cannot be moved or edited. */
  trained: boolean;
  exercises: CoachContextExercise[];
};

export type CoachContextCycle = {
  id: string;
  revision: number;
  startsOn: string;
  endsOn: string;
  goal: string | null;
  source: "manual" | "deterministic" | "ai";
  days: CoachContextDay[];
};

/** What the log actually says about one exercise; never a projection. */
export type CoachHistoryEntry = {
  exerciseId: string;
  name: string;
  completedSessions: number;
  lastPerformedOn: string | null;
  /** Working sets of the most recent finished session, in order. */
  lastWorkingSets: {
    weight: number | null;
    reps: number | null;
    seconds: number | null;
  }[];
  painFlagged: boolean;
};

export type CoachContextProfile = {
  goal: string;
  experience: string;
  availableDays: number[];
  workoutsPerWeek: number | null;
  maxWorkoutMinutes: number;
  effortScale: string;
  unitSystem: string;
  restrictions: PlannerRestriction[];
};

/**
 * Today's check-in as the user recorded it, numbers only.
 *
 * There is no field for the note, and that absence is the mechanism rather
 * than an omission: the allowlist is why a sentence someone typed into the
 * check-in never reaches a provider (docs/AI_SAFETY.md "Privacy"). Kilograms
 * whatever unit the user enters loads in, because that is how it is stored.
 */
export type CoachContextCheckin = {
  energy: number | null;
  soreness: number | null;
  sleepQuality: number | null;
  bodyweightKg: number | null;
};

/**
 * Everything the coach is told about the user, assembled field by field by the
 * conversation service (docs/AI_SAFETY.md "Privacy"). Today's check-in ratings
 * and bodyweight are in; the check-in note, credentials and every other user's
 * data are not.
 */
export type CoachContext = {
  today: string;
  unit: "kg" | "lb";
  cycle: CoachContextCycle | null;
  profile: CoachContextProfile | null;
  equipmentSlugs: string[];
  history: CoachHistoryEntry[];
  /** Null when the user recorded neither a check-in nor a weigh-in today. */
  checkin: CoachContextCheckin | null;
};

/**
 * An action the server has already decided the coach may propose.
 *
 * The model chooses among these and nothing else. A `target_option` carries a
 * server-minted id whose bundle the server recomputes at approval; the model
 * never sees or returns a number it could alter.
 */
export type CoachActionOffer =
  | { kind: "rest_today"; available: boolean; reason: string | null }
  | {
      kind: "reset_plan";
      available: boolean;
      reason: string | null;
      /**
       * The days a fresh plan may start on, in order, when the client can show
       * the day it starts on. Absent for a client that cannot, whose reset
       * always starts today and never follows training.
       */
      startDates?: string[];
      /**
       * The names of the plan's training days, in order of first appearance,
       * when the client can show the day a plan opens with. A reset may name
       * one as the day its fresh plan opens with. Absent for a client that
       * cannot, which never names one; present, and possibly empty, otherwise.
       */
      startWithDays?: string[];
    }
  | { kind: "end_plan"; available: boolean; reason: string | null }
  | { kind: "rewrite_days"; available: boolean; reason: string | null }
  | {
      kind: "extend_plan";
      available: boolean;
      reason: string | null;
      /**
       * The counts of whole weeks the plan could be extended by right now, each
       * with the day the plan would then end on. Empty when the offer is closed.
       * The model names one of these counts and nothing else.
       */
      options: { weeks: 1 | 2; endsOn: string }[];
    }
  | {
      kind: "swap_days";
      available: boolean;
      reason: string | null;
      /**
       * The dates a swap may name, not the pairs it could make.
       *
       * Fourteen dates make ninety-one pairs, and listing them would spend the
       * whole input budget saying what two short rules already say: any two of
       * these, and not two rest days. The model names a pair and the server
       * validates that exact pair against this same list before anything is
       * recorded, so nothing is trusted to the enumeration either way.
       */
      eligibleDates: { date: string; name: string | null; isRest: boolean }[];
      /** Dates already trained on, which cannot be named. */
      trainedDates: string[];
    }
  | {
      kind: "reschedule_days";
      available: boolean;
      reason: string | null;
      /**
       * The dates a rearrangement may name: today and later, nothing trained.
       *
       * The swap offer's list without its past dates. The prompt does not
       * repeat it when the swap offer is listed beside this one; the server
       * validates every date a proposal names against this list either way.
       */
      eligibleDates: { date: string; name: string | null; isRest: boolean }[];
      /** Dates from today on that are already trained, which cannot move. */
      trainedDates: string[];
    }
  | {
      kind: "catch_up_day";
      available: boolean;
      reason: string | null;
      /**
       * The skipped workouts the server would bring to today, most recent first:
       * the same list the Today card and the Plan menu offer. The model names one
       * date from it and nothing else; the server works the slide out itself.
       */
      missed: { date: string; name: string | null }[];
    }
  | {
      kind: "day_edits";
      /**
       * Rows that may take a direct edit, each with what it may take. A row
       * absent from the list may take none.
       */
      rows: CoachDayEditRow[];
      /** The day offsets an exercise may be added to. */
      addDays: number[];
      /**
       * The exercises an addition may name: the candidates the substitute offers
       * list, so they are written once in the prompt and nowhere else.
       */
      addExerciseIds: string[];
    }
  | {
      kind: "target_option";
      optionId: string;
      plannedExerciseId: string;
      exerciseName: string;
      dayOffset: number;
      mode: "keep" | "prescribed";
      summary: string;
    }
  | {
      kind: "substitute";
      plannedExerciseId: string;
      exerciseName: string;
      dayOffset: number;
      candidates: { exerciseId: string; name: string }[];
    };

/** One planned row and the direct edits the server would accept for it. */
export type CoachDayEditRow = {
  plannedExerciseId: string;
  exerciseName: string;
  dayOffset: number;
  /** Reps and weight may be edited. */
  targets: boolean;
  /** Sets may be edited too: the row is not in a group and has no written sets. */
  sets: boolean;
  /** The row may be taken off its day. */
  remove: boolean;
  /** The weights an edit may set, in the user's unit; absent when none may be set. */
  load?: { min: number; max: number };
};

/**
 * Why an exercise carries no numeric option this turn.
 *
 * The server decides what a target may become, so it owns the reason nothing
 * may. Handed only a list with `keep` in it, a coach asked why it cannot go up
 * would have to guess, and a guess about progression is the one thing this
 * surface must never produce — so the reason travels as text the server wrote.
 */
export type CoachEditLimit = {
  plannedExerciseId: string;
  exerciseName: string;
  dayOffset: number;
  reason: string;
};

export type CoachTurn = { role: "user" | "assistant"; text: string };

export type CoachReplyInput = {
  userId: string;
  preferences: CoachPreferences;
  context: CoachContext;
  offers: CoachActionOffer[];
  /** Server-written reasons an exercise has no numeric option to offer. */
  editLimits: CoachEditLimit[];
  /** Recent turns, oldest first, already trimmed to the input budget. */
  history: CoachTurn[];
  /** Older turns were dropped to fit the budget; the coach is told so. */
  historyTrimmed: boolean;
  message: string;
};

export type CoachReply = {
  reply: string;
  /** The coach's own judgement that the message was about training. */
  onTopic: boolean;
  proposal: CoachProposal | null;
  proposalReason: string | null;
  unsupportedRequest: string | null;
};

export type CoachReplyOptions = {
  /** The owner cancelled or the thread was deleted; stop waiting on the model. */
  signal?: AbortSignal | undefined;
};

// --- gateway ---------------------------------------------------------------

export interface AiGateway {
  generateWorkoutPlan(input: PlanGenerationInput): Promise<AiResult<PlanDraftPayload>>;
  coachReply(
    input: CoachReplyInput,
    options?: CoachReplyOptions,
  ): Promise<AiResult<CoachReply>>;
  analyzeExerciseMedia(
    input: MediaAnalysisInput,
  ): Promise<AiResult<ExerciseMediaAnalysis>>;
  summarizeWorkout(input: SummaryInput): Promise<AiResult<WorkoutSummary>>;
  createEmbeddings(input: EmbeddingInput): Promise<AiResult<EmbeddingResult>>;
}
