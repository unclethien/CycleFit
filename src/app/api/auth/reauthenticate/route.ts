import { NextResponse } from "next/server";
import { z } from "zod";
import type { AuthenticationResponseJSON } from "@simplewebauthn/server";

import { requireApiUser } from "@/server/auth/middleware";
import { authenticateWithPassword } from "@/server/auth/password";
import { ScryptBusyError } from "@/server/auth/scrypt-gate";
import { markRecentAuth } from "@/server/auth/session";
import { verifyAuthentication } from "@/server/auth/webauthn";
import { db } from "@/server/db/client";
import {
  AUTH_RATE_LIMIT,
  clearFailures,
  failureDelayMs,
  recordFailure,
} from "@/server/http/rate-limit";
import { apiError, enforceRateLimit, parseJsonBody } from "@/server/http/request";

/**
 * Confirms the signed-in person is at the keyboard now.
 *
 * Adding a password or a passkey asks for a recent authentication
 * (`requireRecentAuth`); this is how a session that has gone quiet earns one
 * without signing out. A password is checked against the signed-in account's
 * own hash, and a passkey assertion must come from a credential that belongs to
 * that same account — an assertion for anyone else confirms nothing. Nothing is
 * created: the only effect is a short-lived cookie bound to this session.
 */
export const dynamic = "force-dynamic";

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
  z.object({ kind: z.literal("password"), password: z.string().min(1).max(256) }),
  z.object({ kind: z.literal("passkey"), response: credentialResponseSchema }),
]);

const FAILED = "That didn't confirm it's you.";

export async function POST(request: Request): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "auth-reauthenticate", AUTH_RATE_LIMIT);
  if (limited) return limited;

  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(request, bodySchema);
  if (!body.ok) return body.response;

  // The same slowdown a sign-in has: a stolen cookie must not be a way to
  // guess the password at the speed of the rate limit.
  const failureKey = `reauthenticate:${auth.user.id}`;
  const waitMs = failureDelayMs(failureKey);
  if (waitMs > 0) {
    return apiError("rate_limited", "Too many attempts. Try again shortly.", {
      headers: { "Retry-After": String(Math.ceil(waitMs / 1000)) },
    });
  }

  let confirmedUserId: string | null;
  try {
    if (body.data.kind === "password") {
      confirmedUserId = await authenticateWithPassword(
        db,
        auth.user.username,
        body.data.password,
      );
    } else {
      const result = await verifyAuthentication(
        body.data.response as unknown as AuthenticationResponseJSON,
      );
      confirmedUserId = result.ok ? result.userId : null;
    }
  } catch (error) {
    if (error instanceof ScryptBusyError) {
      return apiError("rate_limited", "The server is busy. Try again in a moment.", {
        headers: { "Retry-After": "2" },
      });
    }
    throw error;
  }

  if (confirmedUserId !== auth.user.id) {
    recordFailure(failureKey);
    return apiError("unauthorized", FAILED);
  }

  clearFailures(failureKey);
  await markRecentAuth();
  return NextResponse.json({ ok: true });
}
