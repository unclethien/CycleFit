import { NextResponse } from "next/server";
import { z } from "zod";

import { requireApiUser } from "@/server/auth/middleware";
import { removePasskey, renamePasskey } from "@/server/auth/passkeys";
import { currentSessionTokenHash } from "@/server/auth/session";
import { MUTATION_RATE_LIMIT } from "@/server/http/rate-limit";
import { apiError, enforceRateLimit, parseJsonBody } from "@/server/http/request";
import { uuidParams } from "@/server/http/route-params";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ passkeyId: string }> };

const renameSchema = z.object({ label: z.string().trim().min(1).max(60) });

export async function PATCH(
  request: Request,
  context: RouteContext,
): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "passkey-mutate", MUTATION_RATE_LIMIT);
  if (limited) return limited;

  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(request, renameSchema);
  if (!body.ok) return body.response;

  const params = await uuidParams(context.params);

  if (!params.ok) return params.response;

  const { passkeyId } = params.value;
  const renamed = await renamePasskey(auth.user.id, passkeyId, body.data.label);
  if (!renamed) return apiError("not_found", "Passkey not found.");

  return NextResponse.json({ ok: true });
}

export async function DELETE(
  request: Request,
  context: RouteContext,
): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "passkey-mutate", MUTATION_RATE_LIMIT);
  if (limited) return limited;

  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const params = await uuidParams(context.params);

  if (!params.ok) return params.response;

  const { passkeyId } = params.value;

  // Removing a passkey signs out every other device. Keeping this request's own
  // session avoids signing the owner out of the device they are working from.
  const result = await removePasskey(auth.user.id, passkeyId, {
    keepSessionTokenHash: await currentSessionTokenHash(),
  });

  if (!result.ok) {
    if (result.reason === "last_method") {
      return apiError(
        "conflict",
        "This is your only way to sign in. Set a password or add another passkey before removing it.",
      );
    }
    return apiError("not_found", "Passkey not found.");
  }

  // Reported so the UI can tell the user that other devices were signed out —
  // a silent revocation is indistinguishable from none.
  return NextResponse.json({
    ok: true,
    sessionsRevoked: result.sessionsRevoked,
  });
}
