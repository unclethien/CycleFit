import { NextResponse } from "next/server";

import { requireApiUser } from "@/server/auth/middleware";
import { MUTATION_RATE_LIMIT } from "@/server/http/rate-limit";
import { apiError, enforceRateLimit } from "@/server/http/request";
import {
  deleteWorkoutImport,
  readWorkoutImport,
} from "@/server/services/workout-import";

/**
 * `GET /api/imports/[runId]` — the run, its counts, the names still waiting
 * with the ladder's suggestions, the rows that produced no set, and the
 * sessions it created.
 * `DELETE /api/imports/[runId]` — the run, its records and its sessions.
 *
 * Another user's run answers 404, exactly as a missing one does: the two are
 * the same fact from outside, and telling them apart would confirm that an id
 * exists.
 */

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  context: { params: Promise<{ runId: string }> },
): Promise<NextResponse> {
  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const { runId } = await context.params;
  const run = await readWorkoutImport(auth.user.id, runId);

  if (run === null) return apiError("not_found", "That import does not exist.");

  return NextResponse.json({ run });
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ runId: string }> },
): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "import-delete", MUTATION_RATE_LIMIT);
  if (limited) return limited;

  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const { runId } = await context.params;
  const outcome = await deleteWorkoutImport(auth.user.id, runId);

  if (!outcome.ok) return apiError("not_found", "That import does not exist.");

  return new NextResponse(null, { status: 204 });
}
