import { NextResponse } from "next/server";
import { z } from "zod";

import { passwordMatchesUsername, passwordSchema } from "@/lib/auth/password";
import { requireApiUser } from "@/server/auth/middleware";
import {
  authenticateWithPassword,
  hasPassword,
  setPassword,
} from "@/server/auth/password";
import {
  currentSessionTokenHash,
  destroyAllSessionsForUser,
} from "@/server/auth/session";
import { db } from "@/server/db/client";
import { MUTATION_RATE_LIMIT } from "@/server/http/rate-limit";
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

  if (await hasPassword(db, userId)) {
    if (!currentPassword) {
      return apiError("bad_request", "Enter your current password.");
    }
    // Verified rather than trusted from the session: a stolen cookie must not
    // be enough to lock the owner out of their own account.
    if (!(await authenticateWithPassword(db, username, currentPassword))) {
      return apiError("unauthorized", "Current password is incorrect.");
    }
  }

  // Read before the transaction: `cookies()` belongs to the request, not to the
  // database handle.
  const keepTokenHash = await currentSessionTokenHash();

  const sessionsRevoked = await db.transaction(async (tx) => {
    await setPassword(tx, userId, newPassword);

    // Same transaction as the write, so a revocation cannot be lost while the
    // new password commits — the UI would report both either way.
    return destroyAllSessionsForUser(userId, {
      exceptTokenHash: keepTokenHash,
      executor: tx,
    });
  });

  // Reported so the UI can say other devices were signed out; a silent
  // revocation is indistinguishable from none.
  return NextResponse.json({ ok: true, sessionsRevoked });
}
