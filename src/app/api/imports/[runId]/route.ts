import { NextResponse } from "next/server";

import { discardWorkoutImportRequestSchema } from "@/lib/imports/contract";
import { requireApiUser } from "@/server/auth/middleware";
import { MUTATION_RATE_LIMIT } from "@/server/http/rate-limit";
import { apiError, enforceRateLimit, parseJsonBody } from "@/server/http/request";
import { uuidParams } from "@/server/http/route-params";
import {
  deleteWorkoutImport,
  readWorkoutImport,
} from "@/server/services/workout-import";

import { importRefusal } from "../refusals";

/**
 * `GET /api/imports/[runId]` — the run, its counts, the names still waiting
 * with the ladder's suggestions, the rows that produced no set, and the
 * sessions it created.
 * `DELETE /api/imports/[runId]` — the run, its records and its sessions.
 * An optional JSON body, `{ expected: { workouts, sets } }`, names what a
 * discard confirmation showed; given and it no longer matches what the delete
 * would remove, nothing is deleted and the answer is `409 changed` instead.
 * Omitted, the delete is unconditional, as it always was.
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

  const params = await uuidParams(context.params);

  if (!params.ok) return params.response;

  const { runId } = params.value;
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

  const body = await parseJsonBody(request, discardWorkoutImportRequestSchema, 1024);
  if (!body.ok) return body.response;

  const params = await uuidParams(context.params);

  if (!params.ok) return params.response;

  const { runId } = params.value;
  const outcome = await deleteWorkoutImport(
    auth.user.id,
    runId,
    body.data.expected ?? null,
  );

  if (!outcome.ok) return importRefusal(outcome.reason);

  return new NextResponse(null, { status: 204 });
}
