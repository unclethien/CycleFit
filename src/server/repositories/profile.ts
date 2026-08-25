import "server-only";
import { eq } from "drizzle-orm";

import { db } from "@/server/db/client";
import { userProfiles } from "@/server/db/schema";

/**
 * Profile reads (DATA_MODEL.md "Domain: profile & preferences").
 *
 * The row is created at registration with defaults, so it normally exists; the
 * callers still treat it as optional rather than assuming, because a missing
 * profile should degrade to a default rather than fail a request.
 */

/** The zone the user's calendar days are measured in. */
export async function findProfileTimezone(userId: string): Promise<string | undefined> {
  const [row] = await db
    .select({ timezone: userProfiles.timezone })
    .from(userProfiles)
    .where(eq(userProfiles.userId, userId))
    .limit(1);

  return row?.timezone;
}
