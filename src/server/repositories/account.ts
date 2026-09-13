import "server-only";
import { eq } from "drizzle-orm";

import { db } from "@/server/db/client";
import { users } from "@/server/db/schema";
import type { SessionUser } from "@/server/auth/session";

/**
 * The account row itself — what `users` holds, as opposed to the preferences
 * in `user_profiles` (DATA_MODEL.md "Domain: identity & auth").
 *
 * Separate from the profile repository because the name lives on a different
 * table and `savePreferences` replaces the profile columns wholesale: a rename
 * riding in that write would be one more field an older client could erase.
 */

/** The row vanished between the auth check and the write. */
export class UnknownUserError extends Error {
  constructor(readonly userId: string) {
    super("That account no longer exists.");
    this.name = "UnknownUserError";
  }
}

/**
 * Renames the signed-in user, returning the session's view of them.
 *
 * Returned rather than re-read so the caller answers with the row it actually
 * wrote, and throws rather than reporting success on zero rows, for the same
 * reason `findPreferences` treats a missing profile as "deleted mid-request"
 * instead of as a default.
 */
export async function renameUser(
  userId: string,
  displayName: string,
): Promise<SessionUser> {
  const [row] = await db
    .update(users)
    .set({ displayName })
    .where(eq(users.id, userId))
    .returning({
      id: users.id,
      username: users.username,
      displayName: users.displayName,
      isAdmin: users.isAdmin,
    });

  if (!row) throw new UnknownUserError(userId);

  return row;
}
