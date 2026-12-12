import { NextResponse } from "next/server";
import { z } from "zod";

import { pushUnsubscribeSchema } from "@/lib/push/contract";
import { destroySession, getSessionUser } from "@/server/auth/session";
import { enforceRateLimit, parseJsonBody } from "@/server/http/request";
import { MUTATION_RATE_LIMIT } from "@/server/http/rate-limit";
import { deletePushSubscription } from "@/server/push/subscriptions";

export const dynamic = "force-dynamic";

/**
 * What a sign-out may say: the push endpoint of the browser signing out, when
 * it has one. No body, or no endpoint, is a plain sign-out.
 */
const logoutSchema = z.object({
  pushEndpoint: pushUnsubscribeSchema.shape.endpoint.optional(),
});

/**
 * Ends the session, and first forgets the signing-out browser's push endpoint
 * for the account whose session it is.
 *
 * Both in one request, so a sign-out the client sees succeed has always
 * removed the endpoint, and one that fails to remove it never ends the
 * session: the person stays signed in, and the browser, which unsubscribes
 * only after a confirmed sign-out, stays subscribed.
 *
 * An endpoint another account holds is not this session's to remove and is
 * left alone, as are the account's other devices and its topic choices.
 * Without a session there is no account to act for, so only the cookies are
 * cleared, as before.
 */
export async function POST(request: Request): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "auth-logout", MUTATION_RATE_LIMIT);
  if (limited) return limited;

  const body = await parseJsonBody(request, logoutSchema);
  if (!body.ok) return body.response;

  const endpoint = body.data.pushEndpoint;
  if (endpoint !== undefined) {
    const user = await getSessionUser();
    if (user) await deletePushSubscription(user.id, endpoint);
  }

  await destroySession();
  return NextResponse.json({ ok: true });
}
