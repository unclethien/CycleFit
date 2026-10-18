import { NextResponse } from "next/server";

import { requireApiAdmin } from "@/server/auth/middleware";
import { revokeInvite } from "@/server/auth/invites";
import { MUTATION_RATE_LIMIT } from "@/server/http/rate-limit";
import { apiError, enforceRateLimit } from "@/server/http/request";
import { uuidParams } from "@/server/http/route-params";

export const dynamic = "force-dynamic";

export async function DELETE(
  request: Request,
  context: { params: Promise<{ inviteId: string }> },
): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "invite-mutate", MUTATION_RATE_LIMIT);
  if (limited) return limited;

  const auth = await requireApiAdmin();
  if (!auth.ok) return auth.response;

  const params = await uuidParams(context.params);

  if (!params.ok) return params.response;

  const { inviteId } = params.value;

  // Already-used invites are kept: they are the audit trail of who joined how.
  if (!(await revokeInvite(inviteId))) {
    return apiError("not_found", "Invite not found, or already used.");
  }

  return NextResponse.json({ ok: true });
}
