import { NextResponse } from "next/server";
import { z } from "zod";

import { passwordMatchesUsername, passwordSchema } from "@/lib/auth/password";
import { requireApiUser, requireRecentAuth } from "@/server/auth/middleware";
import {
  authenticateWithPassword,
  hasPassword,
  setPassword,
} from "@/server/auth/password";
import { ScryptBusyError } from "@/server/auth/scrypt-gate";
import {
  currentSessionTokenHash,
  destroyAllSessionsForUser,
} from "@/server/auth/session";
import { db } from "@/server/db/client";
import {
  clearFailures,
  failureDelayMs,
  MUTATION_RATE_LIMIT,
  recordFailure,
} from "@/server/http/rate-limit";
import { apiError, enforceRateLimit, parseJsonBody } from "@/server/http/request";

/**
 * Setting or changing the account password from Settings.
 *
 * An account migrated from passkeys has no password to supply, so the current
 * one is required only when there is one. Either way every other session is
 * revoked: a password change that left a stolen cookie working would not be a
 * change at all.
 */
export const dynamic = "force-dynamic";

const bodySchema = z.object({
  currentPassword: z.string().min(1).max(256).optional(),
  newPassword: passwordSchema,
});

export async function PUT(request: Request): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "password-save", MUTATION_RATE_LIMIT);
  if (limited) return limited;

  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(request, bodySchema);
  if (!body.ok) return body.response;

  const { username, id: userId } = auth.user;
  const { currentPassword, newPassword } = body.data;

  // Checked here rather than in the schema because it needs the signed-in
  // account's name, which the body does not carry.
  if (passwordMatchesUsername(newPassword, username)) {
    return apiError("bad_request", "Choose something other than your username.");
  }

  try {
    if (await hasPassword(db, userId)) {
      if (!currentPassword) {
        return apiError("bad_request", "Enter your current password.");
      }
      // Verified rather than trusted from the session: a stolen cookie must not
      // be enough to lock the owner out of their own account. Wrong guesses
      // slow down the same way a sign-in's do, so a cookie is not a free
      // password oracle either.
      const failureKey = `password-change:${userId}`;
      const waitMs = failureDelayMs(failureKey);
      if (waitMs > 0) {
        return apiError(
          "rate_limited",
          "Too many wrong passwords. Try again shortly.",
          {
            headers: { "Retry-After": String(Math.ceil(waitMs / 1000)) },
          },
        );
      }
      if (!(await authenticateWithPassword(db, username, currentPassword))) {
        recordFailure(failureKey);
        return apiError("unauthorized", "Current password is incorrect.");
      }
      clearFailures(failureKey);
    } else {
      // Adding the first password makes a new way to sign in that outlives the
      // cookie asking for it, and there is no current password to prove with,
      // so the confirmation is a recent sign-in or passkey.
      const stale = await requireRecentAuth();
      if (stale) return stale;
    }
  } catch (error) {
    if (error instanceof ScryptBusyError) return busy();
    throw error;
  }

  // Read before the transaction: `cookies()` belongs to the request, not to the
  // database handle.
  const keepTokenHash = await currentSessionTokenHash();

  let sessionsRevoked: number;
  try {
    sessionsRevoked = await db.transaction(async (tx) => {
      await setPassword(tx, userId, newPassword);

      // Same transaction as the write, so a revocation cannot be lost while the
      // new password commits — the UI would report both either way.
      return destroyAllSessionsForUser(userId, {
        exceptTokenHash: keepTokenHash,
        executor: tx,
      });
    });
  } catch (error) {
    if (error instanceof ScryptBusyError) return busy();
    throw error;
  }

  // Reported so the UI can say other devices were signed out; a silent
  // revocation is indistinguishable from none.
  return NextResponse.json({ ok: true, sessionsRevoked });
}

function busy(): NextResponse {
  return apiError("rate_limited", "The server is busy. Try again in a moment.", {
    headers: { "Retry-After": "2" },
  });
}
