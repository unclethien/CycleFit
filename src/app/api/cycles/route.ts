import { NextResponse } from "next/server";

import { cyclePlanSchema, MAX_CYCLE_PLAN_BODY_BYTES } from "@/lib/cycles/plan-input";
import { requireApiUser } from "@/server/auth/middleware";
import { MUTATION_RATE_LIMIT } from "@/server/http/rate-limit";
import { apiError, enforceRateLimit, parseJsonBody } from "@/server/http/request";
import {
  createCycle,
  listCycles,
  IncompatibleRuleError,
  PlanTargetsError,
  UnknownExerciseError,
  InvalidPlanEstimateError,
  WrongCycleLengthError,
} from "@/server/repositories/cycle-editor";

/** The manual cycle builder's list and create. */
export const dynamic = "force-dynamic";

export async function GET(): Promise<NextResponse> {
  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  return NextResponse.json({ cycles: await listCycles(auth.user.id) });
}

export async function POST(request: Request): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "cycle-create", MUTATION_RATE_LIMIT);
  if (limited) return limited;

  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(request, cyclePlanSchema, MAX_CYCLE_PLAN_BODY_BYTES);
  if (!body.ok) return body.response;

  try {
    const cycleId = await createCycle(auth.user.id, body.data);
    return NextResponse.json({ cycleId }, { status: 201 });
  } catch (error) {
    if (error instanceof InvalidPlanEstimateError)
      return apiError("bad_request", error.message);
    if (error instanceof WrongCycleLengthError)
      return apiError("bad_request", error.message, {
        details: { reason: "wrong_cycle_length", expectedDays: error.expectedDays },
      });
    if (error instanceof IncompatibleRuleError) {
      return apiError("bad_request", error.message, { details: error.exerciseIds });
    }
    // Each row the plan's targets do not fit, so the editor can point at it.
    if (error instanceof PlanTargetsError) {
      return apiError("bad_request", error.message, {
        details: { reason: "invalid_targets", problems: error.problems },
      });
    }
    if (error instanceof UnknownExerciseError) {
      return apiError("bad_request", error.message, { details: error.exerciseIds });
    }
    throw error;
  }
}
