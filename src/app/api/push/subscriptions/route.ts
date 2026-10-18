import { NextResponse } from "next/server";

import { pushSubscriptionSchema, pushUnsubscribeSchema } from "@/lib/push/contract";
import { requireApiUser } from "@/server/auth/middleware";
import { MUTATION_RATE_LIMIT } from "@/server/http/rate-limit";
import { apiError, enforceRateLimit, parseJsonBody } from "@/server/http/request";
import { pushUnavailable } from "@/server/push/availability";
import {
  deletePushSubscription,
  PushEndpointOwnedError,
  upsertPushSubscription,
} from "@/server/push/subscriptions";

/**
 * A browser's push endpoint: stored on opt-in, forgotten on opt-out.
 *
 * `POST` is idempotent by endpoint, which is what makes it safe to call from
 * both the settings screen and the worker's `pushsubscriptionchange` handler —
 * a browser that rotated its endpoint behind our back posts the new one and
 * the old row is replaced rather than joined by a duplicate.
 */

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<NextResponse> {
  const disabled = pushUnavailable();
  if (disabled) return disabled;

  const limited = enforceRateLimit(request, "push-subscribe", MUTATION_RATE_LIMIT);
  if (limited) return limited;

  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(request, pushSubscriptionSchema);
  if (!body.ok) return body.response;

  let id: string;
  try {
    id = await upsertPushSubscription(auth.user.id, body.data, {
      userAgent: request.headers.get("user-agent"),
    });
  } catch (error) {
    if (error instanceof PushEndpointOwnedError) {
      return apiError(
        "conflict",
        "That notification endpoint belongs to another account.",
      );
    }
    throw error;
  }

  return NextResponse.json({ subscription: { id, endpoint: body.data.endpoint } });
}

export async function DELETE(request: Request): Promise<NextResponse> {
  const disabled = pushUnavailable();
  if (disabled) return disabled;

  const limited = enforceRateLimit(request, "push-unsubscribe", MUTATION_RATE_LIMIT);
  if (limited) return limited;

  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(request, pushUnsubscribeSchema);
  if (!body.ok) return body.response;

  // Deleting something that is already gone is the outcome the caller wanted,
  // so this does not distinguish "removed" from "was not there".
  await deletePushSubscription(auth.user.id, body.data.endpoint);

  return NextResponse.json({ removed: true });
}
