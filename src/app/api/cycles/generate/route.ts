import { NextResponse } from "next/server";
import { z } from "zod";

import { requireApiUser } from "@/server/auth/middleware";
import { enforceAiQuota } from "@/server/http/ai-quota";
import { MUTATION_RATE_LIMIT } from "@/server/http/rate-limit";
import { apiError, enforceRateLimit, parseJsonBody } from "@/server/http/request";
import { WrongCycleLengthError } from "@/server/repositories/cycle-editor";
import {
  generateFirstCycle,
  readFirstCycleDraft,
} from "@/server/services/first-cycle-generation";

/**
 * Generate the user's first cycle from their onboarding answers.
 *
 * A POST rather than a GET even though it reads like one: generating writes an
 * `ai_runs` row, a draft and a cycle, and it costs a model call. It is also
 * deliberately not idempotent-by-accident — a second call hands back the draft
 * already waiting rather than producing another, and only `regenerate` asks for
 * a new one.
 */
export const dynamic = "force-dynamic";

const requestSchema = z.object({
  /** Throw the waiting draft away and plan again. */
  regenerate: z.boolean().default(false),
  /**
   * The day the fortnight opens on, in the profile's zone. Today when absent.
   *
   * How far ahead it may be is checked in the service rather than here: the
   * bound is relative to today in the profile's zone, and only the service has
   * that zone loaded.
   */
  startsOn: z.iso.date().optional(),
  /**
   * Minted by the client for this request. A request that arrives again with an
   * id a planner run already used is a replay of a call the connection dropped,
   * and is answered with what that run wrote rather than planned a second time.
   */
  requestId: z.uuid().optional(),
});

/**
 * Both refusals are conflicts, so the message is what tells them apart on
 * screen. Mapped here rather than given their own `ApiErrorCode`s: neither is a
 * new kind of failure, they are two states this one endpoint cannot run from.
 */
const FAILURES = {
  not_onboarded: ["conflict", "Finish onboarding first."],
  already_active: ["conflict", "You already have an active cycle."],
  planning_in_progress: [
    "conflict",
    "A plan is already being drafted. Give it a moment.",
  ],
  draft_changed: [
    "conflict",
    "The plan you were replacing changed in the meantime. Reload and look again.",
  ],
} as const;

export async function POST(request: Request): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "cycle-generate", MUTATION_RATE_LIMIT);
  if (limited) return limited;

  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(request, requestSchema);
  if (!body.ok) return body.response;

  let outcome;
  try {
    outcome = await generateFirstCycle(auth.user.id, {
      regenerate: body.data.regenerate,
      ...(body.data.startsOn === undefined ? {} : { startsOn: body.data.startsOn }),
      ...(body.data.requestId === undefined ? {} : { requestId: body.data.requestId }),
      // The per-person ceiling on how many plans the model is asked for, spent
      // only when this request does ask it: a replay, the draft already waiting
      // and a template plan cost nothing. One planner run at a time is enforced
      // where the draft is claimed.
      chargeModelCall: () => enforceAiQuota(auth.user.id, "planner"),
    });
  } catch (error) {
    // The length is chosen before the write and checked again at it, so this
    // only fires when the user's cycle history changed in between.
    if (error instanceof WrongCycleLengthError)
      return apiError("bad_request", error.message, {
        details: { reason: "wrong_cycle_length", expectedDays: error.expectedDays },
      });
    throw error;
  }

  if (!outcome.ok) {
    if (outcome.reason === "model_call_refused") return outcome.refusal;
    if (outcome.reason === "unsupported_schedule") {
      return apiError("conflict", outcome.message);
    }
    if (outcome.reason === "invalid_start_date") {
      return apiError("bad_request", outcome.message);
    }
    const [code, message] = FAILURES[outcome.reason];
    return apiError(code, message);
  }

  // 200, not 201: nothing was created, the caller is being pointed at the draft
  // it already had.
  if (outcome.existing) {
    return NextResponse.json({ cycleId: outcome.cycleId, existing: true });
  }

  return NextResponse.json(
    {
      cycleId: outcome.cycleId,
      source: outcome.source,
      summary: outcome.summary,
      warnings: outcome.warnings,
    },
    { status: 201 },
  );
}

/**
 * Whether a plan is still being drafted, and the draft waiting if there is one.
 *
 * Planning with the model outlasts what a tunnel waits for, so the screen whose
 * POST was cut reads here until its draft appears instead of asking again,
 * which would start a second plan. The screen knows which draft it was
 * replacing and tells the old one from the new.
 */
export async function GET(request: Request): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "cycle-generate-read", MUTATION_RATE_LIMIT);
  if (limited) return limited;

  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  return NextResponse.json(await readFirstCycleDraft(auth.user.id), {
    headers: { "Cache-Control": "no-store" },
  });
}
