import { NextResponse } from "next/server";
import { z } from "zod";

import { normalizeUsername, usernameSchema } from "@/lib/auth/username";
import { authenticateWithPassword } from "@/server/auth/password";
import { ScryptBusyError } from "@/server/auth/scrypt-gate";
import { createSession, sweepExpiredSessions } from "@/server/auth/session";
import { db } from "@/server/db/client";
import { env } from "@/server/env";
import {
  AUTH_RATE_LIMIT,
  checkQuota,
  clearFailures,
  clientKey,
  failureDelayMs,
  LOGIN_GLOBAL_RATE_LIMIT,
  peekQuota,
  recordFailure,
} from "@/server/http/rate-limit";
import { apiError, enforceRateLimit, parseJsonBody } from "@/server/http/request";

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

const GLOBAL_LOGIN_KEY = "auth-login-global";

const bodySchema = z.object({
  username: usernameSchema,
  // No minimum here, unlike registration: a password shorter than the rule is
  // simply wrong, and saying so would confirm the name exists.
  password: z.string().min(1).max(256),
});

export async function POST(request: Request): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "auth-login", AUTH_RATE_LIMIT);
  if (limited) return limited;

  // Every attempt costs a memory-hard hash, so the whole instance has a ceiling
  // too: a flood spread over many addresses, or over one IPv6 prefix, is
  // invisible to the per-address rule above. Only FAILED sign-ins count toward
  // it, so the owner's own correct sign-ins never use it up. It is checked here,
  // before the body is read or the password verified, so once failures from
  // anywhere have filled it, every sign-in is refused, the owner's correct
  // password included, until its window ends.
  const global = peekQuota(GLOBAL_LOGIN_KEY, LOGIN_GLOBAL_RATE_LIMIT);
  if (!global.ok) return tooMany(global.retryAfterSeconds);

  const body = await parseJsonBody(request, bodySchema);
  if (!body.ok) return body.response;

  // Keyed by the account AND the client bucket (an IPv4 address, an IPv6 /64,
  // or the one bucket every unidentified caller shares), so guessing one name
  // from one bucket delays that bucket only: the owner in another bucket is not
  // delayed. A guesser who can present a new address per attempt meets a fresh
  // delay each time; the ceiling above is what bounds them.
  const attemptKey = clientKey(
    request,
    `auth-login-user:${normalizeUsername(body.data.username)}`,
    env.TRUSTED_PROXY_HOPS,
    env.TRUST_CF_CONNECTING_IP,
  );

  // Checked before the hash: a delayed name costs no scrypt, which is what keeps
  // the delay from being a way to spend the server's memory.
  const waitMs = failureDelayMs(attemptKey);
  if (waitMs > 0) return tooMany(Math.ceil(waitMs / 1000));

  let userId: string | null;
  try {
    userId = await authenticateWithPassword(db, body.data.username, body.data.password);
  } catch (error) {
    // The hash line is full: say so at once rather than queue behind a flood.
    if (error instanceof ScryptBusyError) return tooMany(2);
    throw error;
  }

  if (!userId) {
    // Only failures count against the name from this client bucket, so a
    // person signing in from several devices never delays themselves with
    // their own successes.
    recordFailure(attemptKey);
    checkQuota(GLOBAL_LOGIN_KEY, LOGIN_GLOBAL_RATE_LIMIT);
    return apiError("unauthorized", SIGN_IN_FAILED);
  }

  clearFailures(attemptKey);
  await createSession(userId);

  // Opportunistic, as on the WebAuthn options route: expired rows are already
  // filtered out of reads, so this is about the table not growing forever.
  await sweepExpiredSessions();

  return NextResponse.json({ ok: true });
}

function tooMany(retryAfterSeconds: number): NextResponse {
  return apiError("rate_limited", "Too many sign-in attempts. Try again shortly.", {
    headers: { "Retry-After": String(Math.max(1, retryAfterSeconds)) },
  });
}
