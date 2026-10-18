import { NextResponse } from "next/server";
import { z } from "zod";

import {
  buildAuthenticationOptions,
  buildRegistrationOptions,
  sweepExpiredChallenges,
} from "@/server/auth/webauthn";
import { requireRecentAuth } from "@/server/auth/middleware";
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
  /** Adding a passkey to the signed-in account; accounts are created with a password. */
  z.object({ kind: z.literal("registration") }),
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

  // A passkey is always added to an existing account: registration creates the
  // account with a username and password, and this ceremony only adds a way to
  // sign into it.
  const currentUser = await getSessionUser();
  if (!currentUser) return apiError("unauthorized", "Sign in required.");

  // A new passkey outlives the cookie that added it, so it takes a recent
  // authentication on top of the session.
  const stale = await requireRecentAuth();
  if (stale) return stale;

  return NextResponse.json(
    await buildRegistrationOptions({
      userName: currentUser.username,
      userDisplayName: currentUser.displayName,
      userId: currentUser.id,
    }),
  );
}
