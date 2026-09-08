import { NextResponse } from "next/server";
import { z } from "zod";

import {
  buildAuthenticationOptions,
  buildRegistrationOptions,
  sweepExpiredChallenges,
} from "@/server/auth/webauthn";
import { displayNameSchema } from "@/lib/auth/display-name";
import { findUsableInvite, isFirstUserBootstrap } from "@/server/auth/invites";
import { getSessionUser, sweepExpiredSessions } from "@/server/auth/session";
import { AUTH_RATE_LIMIT } from "@/server/http/rate-limit";
import { apiError, enforceRateLimit, parseJsonBody } from "@/server/http/request";

/**
 * Step 1 of both WebAuthn ceremonies: hand the browser its options.
 *
 * Never cached — options embed a single-use challenge.
 */
export const dynamic = "force-dynamic";

const bodySchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("registration"),
    displayName: displayNameSchema,
    /** Required for every registration after the first user. */
    inviteToken: z.string().trim().min(1).max(200).optional(),
  }),
  z.object({ kind: z.literal("authentication") }),
]);

export async function POST(request: Request): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "auth-options", AUTH_RATE_LIMIT);
  if (limited) return limited;

  const body = await parseJsonBody(request, bodySchema);
  if (!body.ok) return body.response;

  // Opportunistic sweep: these routes run rarely enough that piggybacking the
  // cleanup here avoids needing a scheduler for a table that holds seconds of data.
  // Sessions are swept alongside: reads already filter expired rows out with a
  // predicate, so this is about the table not growing for the life of the
  // instance rather than about correctness.
  await sweepExpiredChallenges();
  await sweepExpiredSessions();

  if (body.data.kind === "authentication") {
    return NextResponse.json(await buildAuthenticationOptions());
  }

  // An already-signed-in user is adding a second passkey.
  const currentUser = await getSessionUser();
  if (currentUser) {
    return NextResponse.json(
      await buildRegistrationOptions({
        userName: currentUser.displayName,
        userDisplayName: currentUser.displayName,
        userId: currentUser.id,
      }),
    );
  }

  const bootstrap = await isFirstUserBootstrap();
  if (!bootstrap) {
    const { inviteToken } = body.data;
    if (!inviteToken) {
      return apiError("forbidden", "Registration requires an invite.");
    }
    if (!(await findUsableInvite(inviteToken))) {
      return apiError("forbidden", "This invite is invalid, used, or expired.");
    }
  }

  return NextResponse.json(
    await buildRegistrationOptions({
      userName: body.data.displayName,
      userDisplayName: body.data.displayName,
    }),
  );
}
