/**
 * The AI boundary (AI_ARCHITECTURE.md "AiGateway interface").
 *
 * Two implementations exist, selected once at boot by ENABLE_AI:
 * OmniRouterGateway, which calls the user's own router, and FakeGateway, which
 * calls nothing. Callers are application services and depend on this interface
 * only, so swapping implementations is a binding change rather than a
 * conditional threaded through every call site.
 *
 * Only `generateWorkoutPlan` is implemented for real; the other three roles
 * throw until the slices that need them.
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
import type { PlanDraftPayload, PlanGenerationInput } from "@/domain/planning/contract";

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
  generateWorkoutPlan(input: PlanGenerationInput): Promise<AiResult<PlanDraftPayload>>;
  analyzeExerciseMedia(
    input: MediaAnalysisInput,
  ): Promise<AiResult<ExerciseMediaAnalysis>>;
  summarizeWorkout(input: SummaryInput): Promise<AiResult<WorkoutSummary>>;
  createEmbeddings(input: EmbeddingInput): Promise<AiResult<EmbeddingResult>>;
}
