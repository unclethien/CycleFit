import { NextResponse } from "next/server";

import { cyclePlanSchema } from "@/lib/cycles/plan-input";
import { requireApiUser } from "@/server/auth/middleware";
import { MUTATION_RATE_LIMIT } from "@/server/http/rate-limit";
import { apiError, enforceRateLimit, parseJsonBody } from "@/server/http/request";
import {
  CycleNotEditableError,
  IncompatiblePrescriptionError,
  deleteDraftCycle,
  findEditableCycle,
  replaceCyclePlan,
  UnknownExerciseError,
  InvalidPlanEstimateError,
  WrongCycleLengthError,
} from "@/server/repositories/cycle-editor";

/** One cycle: read the whole tree, replace it, or throw a draft away. */
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ cycleId: string }> };

export async function GET(_request: Request, context: Context): Promise<NextResponse> {
  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const { cycleId } = await context.params;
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

  const body = await parseJsonBody(request, cyclePlanSchema);
  if (!body.ok) return body.response;

  const { cycleId } = await context.params;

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

  const { cycleId } = await context.params;
  const deleted = await deleteDraftCycle(auth.user.id, cycleId);

  // A cycle that exists but is not a draft is history; refusing to say which of
  // the two it was keeps this from being a probe for another user's ids.
  if (!deleted) return apiError("not_found", "That draft does not exist.");

  return NextResponse.json({ cycleId });
}
