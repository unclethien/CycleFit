import { NextResponse } from "next/server";

import { requireApiUser } from "@/server/auth/middleware";
import { MUTATION_RATE_LIMIT } from "@/server/http/rate-limit";
import { apiError, enforceRateLimit } from "@/server/http/request";
import { uuidParams } from "@/server/http/route-params";
import {
  deleteInspiration,
  getInspirationDetail,
} from "@/server/services/inspirations";

/**
 * `GET /api/inspirations/[id]` — one entry with its candidates.
 * `DELETE /api/inspirations/[id]` — the entry, its candidates and its file.
 *
 * Another user's entry answers 404, exactly as a missing one does: the two are
 * the same fact from outside, and telling them apart would confirm that an id
 * exists.
 */

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const params = await uuidParams(context.params);

  if (!params.ok) return params.response;

  const { id } = params.value;
  const inspiration = await getInspirationDetail(auth.user.id, id);

  if (inspiration === null) {
    return apiError("not_found", "That inbox entry does not exist.");
  }

  return NextResponse.json({ inspiration });
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "inspiration-delete", MUTATION_RATE_LIMIT);
  if (limited) return limited;

  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const params = await uuidParams(context.params);

  if (!params.ok) return params.response;

  const { id } = params.value;
  const outcome = await deleteInspiration(auth.user.id, id);

  if (!outcome.ok) {
    return apiError("not_found", "That inbox entry does not exist.");
  }

  return new NextResponse(null, { status: 204 });
}
