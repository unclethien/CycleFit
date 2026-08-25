/**
 * The AI boundary (AI_ARCHITECTURE.md "AiGateway interface").
 *
 * Two implementations exist, selected once at boot by ENABLE_AI:
 * OmniRouterGateway (Phase 5) and FakeGateway (here, from Phase 1). Callers
 * are application services and depend on this interface only, so swapping
 * implementations is a binding change rather than a conditional threaded
 * through every call site.
 *
 * AI never touches Drizzle and never computes progression — it selects among
 * deterministic allowed-actions and writes human explanations.
 *
 * Not `server-only`: the payload types are shared with client components that
 * render a draft for review. Only the implementations are server-bound.
 */

/**
 * Every AI call returns this envelope, success or failure.
 *
 * `runId` is always present because AI_ARCHITECTURE.md requires an `ai_runs`
 * row either way — a failed call that left no trace would be invisible in the
 * run history the user reviews.
 */
export type AiResult<T> = {
  data: T;
  /** `ai_runs.id`. Recorded on success and failure alike. */
  runId: string;
  /** What OmniRouter actually resolved the role to; null for the fake. */
  resolvedModel: string | null;
  /** True when the first response failed validation and the repair pass fixed it. */
  repaired: boolean;
};

/** Logical model roles. Resolution happens in OmniRouter, never in app code. */
export type AiModelRole = "planner" | "video" | "fast" | "embedding";

// --- planner ---------------------------------------------------------------

/**
 * One action the deterministic engine has already decided is legal for this
 * exercise. The planner picks from this set and may not invent alternatives.
 */
export type AllowedAction = {
  id: string;
  exerciseId: string;
  kind: string;
  description: string;
};

export type PlanGenerationInput = {
  userId: string;
  /** Null for the first cycle, which is generated from onboarding answers. */
  cycleReviewId: string | null;
  allowedActions: AllowedAction[];
  /** Free-form deterministic context (goals, availability, restrictions). */
  context: Record<string, unknown>;
};

export type PlanDraftExercise = {
  exerciseId: string;
  /** Must match an `AllowedAction.id` from the input. Enforced in validation. */
  allowedActionId: string;
  targetSets: number;
  targetRepsLow: number;
  targetRepsHigh: number;
  targetLoadKg: number | null;
  /** User-facing rationale. May reword a deterministic explanation, never invent numbers. */
  explanation: string;
};

export type PlanDraftDay = {
  /** 1-14 within the cycle. */
  dayIndex: number;
  title: string;
  isRestDay: boolean;
  exercises: PlanDraftExercise[];
};

export type PlanDraftPayload = {
  cycleTitle: string;
  summary: string;
  days: PlanDraftDay[];
};

// --- video -----------------------------------------------------------------

export type MediaAnalysisInput = {
  /** Server-side path under MEDIA_STORAGE_PATH, or an external URL. */
  mediaRef: string;
  mimeType: string;
  userNotes?: string;
};

export type DetectedExercise = {
  name: string;
  confidence: number;
  startSeconds: number | null;
  endSeconds: number | null;
  approximateReps: number | null;
};

export type ExerciseMediaAnalysis = {
  detected: DetectedExercise[];
  notes: string;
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

// --- gateway ---------------------------------------------------------------

export interface AiGateway {
  generateWorkoutPlan(
    input: PlanGenerationInput,
  ): Promise<AiResult<PlanDraftPayload>>;
  analyzeExerciseMedia(
    input: MediaAnalysisInput,
  ): Promise<AiResult<ExerciseMediaAnalysis>>;
  summarizeWorkout(input: SummaryInput): Promise<AiResult<WorkoutSummary>>;
  createEmbeddings(input: EmbeddingInput): Promise<AiResult<EmbeddingResult>>;
}
