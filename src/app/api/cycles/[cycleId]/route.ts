import { NextResponse } from "next/server";

import { cyclePlanSchema, MAX_CYCLE_PLAN_BODY_BYTES } from "@/lib/cycles/plan-input";
import { requireApiUser } from "@/server/auth/middleware";
import { MUTATION_RATE_LIMIT } from "@/server/http/rate-limit";
import { apiError, enforceRateLimit, parseJsonBody } from "@/server/http/request";
import { uuidParams } from "@/server/http/route-params";
import {
  CycleNotEditableError,
  IncompatiblePrescriptionError,
  findEditableCycle,
  replaceCyclePlan,
  IncompatibleRuleError,
  PlanTargetsError,
  UnknownExerciseError,
  InvalidPlanEstimateError,
  WrongCycleLengthError,
} from "@/server/repositories/cycle-editor";
import { deleteCycle } from "@/server/services/plan-ending";

/** One cycle: read the whole tree, replace it, or delete a plan nobody trained on. */
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ cycleId: string }> };

export async function GET(_request: Request, context: Context): Promise<NextResponse> {
  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const params = await uuidParams(context.params);

  if (!params.ok) return params.response;

  const { cycleId } = params.value;
  const cycle = await findEditableCycle(auth.user.id, cycleId);

  // Someone else's cycle is "not found", not "forbidden": answering differently
  // would confirm the id exists to a caller who has no business knowing.
  if (!cycle) return apiError("not_found", "That cycle does not exist.");

  return NextResponse.json({ cycle });
}

export async function PUT(request: Request, context: Context): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "cycle-update", MUTATION_RATE_LIMIT);
  if (limited) return limited;

  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(request, cyclePlanSchema, MAX_CYCLE_PLAN_BODY_BYTES);
  if (!body.ok) return body.response;

  const params = await uuidParams(context.params);

  if (!params.ok) return params.response;

  const { cycleId } = params.value;

  try {
    const replaced = await replaceCyclePlan(auth.user.id, cycleId, body.data);
    if (!replaced) return apiError("not_found", "That cycle does not exist.");

    return NextResponse.json({ cycleId });
  } catch (error) {
    if (error instanceof InvalidPlanEstimateError)
      return apiError("bad_request", error.message);
    if (error instanceof WrongCycleLengthError)
      return apiError("bad_request", error.message, {
        details: { reason: "wrong_cycle_length", expectedDays: error.expectedDays },
      });
    if (
      error instanceof CycleNotEditableError ||
      error instanceof IncompatiblePrescriptionError
    ) {
      return apiError("conflict", error.message);
    }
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

export async function DELETE(
  request: Request,
  context: Context,
): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "cycle-delete", MUTATION_RATE_LIMIT);
  if (limited) return limited;

  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const params = await uuidParams(context.params);

  if (!params.ok) return params.response;

  const { cycleId } = params.value;
  const outcome = await deleteCycle(auth.user.id, cycleId);

  // Someone else's cycle is "not found" like a missing one; the refusals below
  // are only ever reached for a cycle the caller owns.
  if (!outcome.ok) {
    const [code, message] = DELETE_FAILURES[outcome.reason];
    return outcome.reason === "not_found"
      ? apiError(code, message)
      : apiError(code, message, { details: { reason: outcome.reason } });
  }

  return NextResponse.json({ cycleId });
}

const DELETE_FAILURES = {
  not_found: ["not_found", "That cycle does not exist."],
  has_workouts: [
    "conflict",
    "Workouts were logged on this plan, so it can only be ended, not deleted.",
  ],
  finished: ["conflict", "A finished plan stays in your history."],
} as const;
