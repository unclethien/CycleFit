import { NextResponse } from "next/server";
import { z } from "zod";

import { displayNameSchema } from "@/lib/auth/display-name";
import { requireApiUser } from "@/server/auth/middleware";
import { MUTATION_RATE_LIMIT } from "@/server/http/rate-limit";
import { apiError, enforceRateLimit, parseJsonBody } from "@/server/http/request";
import { renameUser, UnknownUserError } from "@/server/repositories/account";

/**
 * The account's own write: what the user is called.
 *
 * Its own route rather than a field of the preferences PUT because the name is
 * on `users` while every preference is on `user_profiles`, and that PUT
 * replaces its columns wholesale — a name travelling in it would be erasable by
 * any client that omitted it. Same guard order as every other mutation here
 * (rate limit → auth → parse), and it answers with the session's view of the
 * user so the caller can prime the session cache instead of re-reading it.
 */

export const dynamic = "force-dynamic";

const bodySchema = z.object({ displayName: displayNameSchema });

export async function PUT(request: Request): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "account-save", MUTATION_RATE_LIMIT);
  if (limited) return limited;

  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(request, bodySchema);
  if (!body.ok) return body.response;

  try {
    const user = await renameUser(auth.user.id, body.data.displayName);
    return NextResponse.json({ user });
  } catch (error) {
    // Deleted between the auth check and this write; nothing to rename.
    if (error instanceof UnknownUserError) {
      return apiError("not_found", error.message);
    }
    throw error;
  }
}
