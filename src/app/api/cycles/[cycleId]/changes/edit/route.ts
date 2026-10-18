import { NextResponse } from "next/server";
import { editDraftRequestSchema } from "@/lib/cycles/edit-proposal";
import { requireApiUser } from "@/server/auth/middleware";
import { MUTATION_RATE_LIMIT } from "@/server/http/rate-limit";
import { apiError, enforceRateLimit, parseJsonBody } from "@/server/http/request";
import { uuidParams } from "@/server/http/route-params";
import {
  draftEditProposal,
  type EditFailure,
} from "@/server/services/coach-plan-proposal";

export const dynamic = "force-dynamic";

const STATUS: Record<EditFailure, "not_found" | "bad_request" | "conflict"> = {
  not_found: "not_found",
  invalid_edit: "bad_request",
  not_editable: "bad_request",
  out_of_bounds: "bad_request",
  not_active: "conflict",
  stale_revision: "conflict",
  context_changed: "conflict",
  evidence_consumed: "conflict",
};

/**
 * Drafts an edit the owner typed or picked, as a pending request.
 *
 * Every item is checked against options computed from the live plan before
 * anything is recorded, and nothing changes here: the response is the diff to
 * review, and approval goes through the shared apply endpoint, which checks it
 * all again under the cycle's lock.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ cycleId: string }> },
): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "cycle-change-edit", MUTATION_RATE_LIMIT);
  if (limited) return limited;
  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;
  const body = await parseJsonBody(request, editDraftRequestSchema, 16 * 1024);
  if (!body.ok) return body.response;
  const params = await uuidParams(context.params);
  if (!params.ok) return params.response;
  const { cycleId } = params.value;

  const outcome = await draftEditProposal(auth.user.id, cycleId, {
    requestId: body.data.requestId,
    expectedRevision: body.data.expectedRevision,
    source: "user",
    reason: body.data.reason ?? null,
    items: body.data.items,
  });
  if (!outcome.ok) {
    return apiError(STATUS[outcome.reason], outcome.message, {
      details: { reason: outcome.reason },
    });
  }
  return NextResponse.json(
    {
      replayed: outcome.replayed,
      request: {
        requestId: outcome.requestId,
        kind: "edit",
        expectedRevision: outcome.preview.expectedRevision,
        contextHash: outcome.preview.contextHash,
        draftId: outcome.draftId,
      },
      preview: outcome.preview,
    },
    { status: outcome.replayed ? 200 : 201, headers: { "Cache-Control": "no-store" } },
  );
}
