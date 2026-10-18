import { NextResponse } from "next/server";
import { z } from "zod";

import { nextCycleResultSchema } from "@/lib/reviews/contract";
import { requireApiUser } from "@/server/auth/middleware";
import { enforceAiQuota } from "@/server/http/ai-quota";
import { MUTATION_RATE_LIMIT } from "@/server/http/rate-limit";
import {
  apiError,
  enforceRateLimit,
  isPayloadTooLarge,
  parseJsonBody,
  type ApiErrorCode,
} from "@/server/http/request";
import { uuidParams } from "@/server/http/route-params";
import {
  generateNextCycle,
  readNextCycleDraft,
  type NextCycleGenerationRefusal,
} from "@/server/services/ai-next-cycle";

/**
 * The next fortnight as the model would write it, adapted from this cycle's
 * review.
 *
 * Beside the deterministic endpoint rather than instead of it: the two answer
 * the same question and the user picks which one to ask, so both live under the
 * review the plan is built from. This one produces a draft and never activates
 * it — a person decides what goes live (docs/AI_SAFETY.md) — and it answers
 * honestly when the engine's plan stood in for the model's.
 */
export const dynamic = "force-dynamic";

const requestSchema = z.strictObject({
  /** Throw the waiting draft away and plan again. */
  regenerate: z.boolean().default(false),
  /**
   * Minted by the client for this request. A request that arrives again with an
   * id a planner run already used is a replay of a call the connection dropped,
   * and is answered with what that run wrote rather than planned a second time.
   */
  requestId: z.uuid().optional(),
});

/**
 * Each refusal's status and sentence.
 *
 * The reason travels in the body as well as the message: the screen has a
 * different next step for each of them — recompute a stale review, finish
 * onboarding, decide about the plan already waiting — and parsing prose to work
 * out which would be worse than saying it.
 */
const FAILURES = {
  not_found: ["not_found", "That cycle does not exist."],
  not_onboarded: ["conflict", "Finish onboarding before planning another cycle."],
  no_review: ["conflict", "Review this cycle before planning the next one."],
  stale_review: [
    "conflict",
    "A workout was logged after this review; refresh it before planning.",
  ],
  already_active: ["conflict", "You already have an active cycle."],
  draft_exists: ["conflict", "Decide about the plan already waiting for you first."],
  ai_disabled: ["conflict", "This app is running without an AI planner."],
  planning_in_progress: [
    "conflict",
    "A plan is already being drafted. Give it a moment.",
  ],
  draft_changed: [
    "conflict",
    "The plan you were replacing changed in the meantime. Reload and look again.",
  ],
  invalid: ["bad_request", "The planned cycle no longer fits your profile."],
} as const satisfies Record<
  NextCycleGenerationRefusal,
  readonly [ApiErrorCode, string]
>;

export async function POST(
  request: Request,
  context: { params: Promise<{ cycleId: string }> },
): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "cycle-ai-plan", MUTATION_RATE_LIMIT);
  if (limited) return limited;

  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(request, requestSchema);
  if (!body.ok) {
    if (isPayloadTooLarge(body.response)) return body.response;
    return refusal("invalid", "That is not a request this endpoint accepts.");
  }

  const params = await uuidParams(context.params);

  if (!params.ok) return params.response;

  // After everything that can refuse the request for being malformed: a
  // refused request must not spend the person's planning budget.
  const overQuota = enforceAiQuota(auth.user.id, "planner");
  if (overQuota) return overQuota;

  const { cycleId } = params.value;
  const outcome = await generateNextCycle(auth.user.id, cycleId, {
    regenerate: body.data.regenerate,
    ...(body.data.requestId === undefined ? {} : { requestId: body.data.requestId }),
  });

  if (!outcome.ok) return refusal(outcome.reason, FAILURES[outcome.reason][1]);

  // 200 rather than 201 even for a new draft: the caller is being pointed at a
  // cycle to open, and `existing` is what says whether it was just written.
  //
  // Field by field rather than by spread: the outcome carries the discriminant
  // the service answers with, and the body is the contract the client parses.
  return NextResponse.json(
    nextCycleResultSchema.parse({
      cycleId: outcome.cycleId,
      existing: outcome.existing,
      source: outcome.source,
      summary: outcome.summary,
      warnings: outcome.warnings,
      fallbackReason: outcome.fallbackReason,
    }),
  );
}

/**
 * A refusal carrying both the reason and the usual error envelope, so a client
 * that only reads the message still shows something useful.
 *
 * The status comes from `apiError` rather than from a second table here: this
 * endpoint's refusals are ordinary conflicts and not-founds, and a private copy
 * of the code-to-status mapping is how the two would drift.
 */
function refusal(reason: NextCycleGenerationRefusal, message: string): NextResponse {
  const [code] = FAILURES[reason];
  const { status } = apiError(code, message);

  return NextResponse.json({ reason, error: { code, message } }, { status });
}

/**
 * Whether a plan is still being drafted, and the draft waiting for this review
 * if there is one.
 *
 * Planning with the model outlasts what a tunnel waits for, so the screen whose
 * POST was cut reads here until its draft appears instead of asking again,
 * which would start a second plan.
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ cycleId: string }> },
): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "cycle-ai-plan-read", MUTATION_RATE_LIMIT);
  if (limited) return limited;

  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const params = await uuidParams(context.params);

  if (!params.ok) return params.response;

  const { cycleId } = params.value;
  return NextResponse.json(await readNextCycleDraft(auth.user.id, cycleId), {
    headers: { "Cache-Control": "no-store" },
  });
}
