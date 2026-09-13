import { NextResponse } from "next/server";
import { z } from "zod";

import { normalizeUsername, usernameSchema } from "@/lib/auth/username";
import { authenticateWithPassword } from "@/server/auth/password";
import { createSession, sweepExpiredSessions } from "@/server/auth/session";
import { db } from "@/server/db/client";
import {
  AUTH_RATE_LIMIT,
  checkRateLimit,
  PASSWORD_LOGIN_RATE_LIMIT,
} from "@/server/http/rate-limit";
import {
  apiError,
  enforceRateLimit,
  enforceRateLimitKey,
  parseJsonBody,
} from "@/server/http/request";

/** Sign-in with username and password. Never cached — it writes a session cookie. */
export const dynamic = "force-dynamic";

/**
 * One message for every way a sign-in can fail.
 *
 * Written once and shared byte for byte: an unknown username and a wrong
 * password must be indistinguishable, and two separately-worded strings drift
 * apart the first time one of them is edited.
 */
const SIGN_IN_FAILED = "Sign-in failed.";

const bodySchema = z.object({
  username: usernameSchema,
  // No minimum here, unlike registration: a password shorter than the rule is
  // simply wrong, and saying so would confirm the name exists.
  password: z.string().min(1).max(256),
});

export async function POST(request: Request): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "auth-login", AUTH_RATE_LIMIT);
  if (limited) return limited;

  const body = await parseJsonBody(request, bodySchema);
  if (!body.ok) return body.response;

  // Keyed by the account rather than the caller, so guessing one name from a
  // thousand addresses still runs out of attempts.
  const attemptKey = `auth-login-user:${normalizeUsername(body.data.username)}`;

  // Peeked before the hash: a locked name costs no scrypt, which is what keeps
  // the limiter from being a way to spend the server's memory.
  const lockedOut = enforceRateLimitKey(attemptKey, PASSWORD_LOGIN_RATE_LIMIT);
  if (lockedOut) return lockedOut;

  const userId = await authenticateWithPassword(
    db,
    body.data.username,
    body.data.password,
  );

  if (!userId) {
    // Only failures count against the name, so a person signing in from
    // several devices never locks themselves out with their own successes.
    checkRateLimit(attemptKey, PASSWORD_LOGIN_RATE_LIMIT);
    return apiError("unauthorized", SIGN_IN_FAILED);
  }

  await createSession(userId);

  // Opportunistic, as on the WebAuthn options route: expired rows are already
  // filtered out of reads, so this is about the table not growing forever.
  await sweepExpiredSessions();

  return NextResponse.json({ ok: true });
}
