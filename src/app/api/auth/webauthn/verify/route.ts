import { NextResponse } from "next/server";
import { z } from "zod";
import type {
  AuthenticationResponseJSON,
  RegistrationResponseJSON,
} from "@simplewebauthn/server";

import {
  verifyAdditionalCredential,
  verifyAuthentication,
} from "@/server/auth/webauthn";
import { requireRecentAuth } from "@/server/auth/middleware";
import { createSession, getSessionUser } from "@/server/auth/session";
import { AUTH_RATE_LIMIT } from "@/server/http/rate-limit";
import { apiError, enforceRateLimit, parseJsonBody } from "@/server/http/request";

/** Step 2 of both ceremonies: verify the authenticator's response. */
export const dynamic = "force-dynamic";

/**
 * The authenticator response is validated structurally here and
 * cryptographically by @simplewebauthn. Zod's job is only to reject a body
 * that is not shaped like a WebAuthn response at all — passthrough keeps the
 * fields the library needs without this schema having to track the spec.
 */
const credentialResponseSchema = z
  .object({
    id: z.string().min(1),
    rawId: z.string().min(1),
    type: z.literal("public-key"),
    response: z.object({}).passthrough(),
    clientExtensionResults: z.object({}).passthrough().optional(),
  })
  .passthrough();

const bodySchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("registration"),
    credentialLabel: z.string().trim().min(1).max(60).optional(),
    response: credentialResponseSchema,
  }),
  z.object({
    kind: z.literal("authentication"),
    response: credentialResponseSchema,
  }),
]);

export async function POST(request: Request): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "auth-verify", AUTH_RATE_LIMIT);
  if (limited) return limited;

  const body = await parseJsonBody(request, bodySchema);
  if (!body.ok) return body.response;

  if (body.data.kind === "authentication") {
    const result = await verifyAuthentication(
      body.data.response as unknown as AuthenticationResponseJSON,
    );

    if (!result.ok) {
      // Deliberately generic: distinguishing "unknown credential" from "bad
      // signature" would tell a prober which credential ids are real.
      return apiError("unauthorized", "Sign-in failed.");
    }

    await createSession(result.userId);
    return NextResponse.json({ ok: true });
  }

  // A registration ceremony only ever adds a passkey to the signed-in account;
  // accounts themselves are created through the password route.
  const currentUser = await getSessionUser();
  if (!currentUser) return apiError("unauthorized", "Sign in required.");

  const stale = await requireRecentAuth();
  if (stale) return stale;

  const added = await verifyAdditionalCredential({
    response: body.data.response as unknown as RegistrationResponseJSON,
    userId: currentUser.id,
    ...(body.data.credentialLabel
      ? { credentialLabel: body.data.credentialLabel }
      : {}),
  });

  if (!added.ok) return apiError("bad_request", added.reason);
  return NextResponse.json({ ok: true });
}
