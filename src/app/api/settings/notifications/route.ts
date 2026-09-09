import { NextResponse } from "next/server";

import { notificationPreferencesSchema } from "@/lib/push/contract";
import { requireApiUser } from "@/server/auth/middleware";
import { MUTATION_RATE_LIMIT } from "@/server/http/rate-limit";
import { enforceRateLimit, parseJsonBody } from "@/server/http/request";
import { pushUnavailable } from "@/server/push/availability";
import {
  readNotificationPreferences,
  saveNotificationPreferences,
} from "@/server/push/subscriptions";

/**
 * Per-topic consent (PRODUCT_SPEC.md §21).
 *
 * `PUT` replaces every topic in one write, the same idempotent shape the rest
 * of the settings screen uses: a partial patch would let a screen rendered
 * before a topic existed silently turn it off, and there is no state here
 * worth merging.
 *
 * A user with no row reads as every topic off rather than as a 404 — that is
 * the honest answer for somebody who never opened the screen, and it means the
 * row is created by consent and by nothing else.
 */

export const dynamic = "force-dynamic";

export async function GET(): Promise<NextResponse> {
  const disabled = pushUnavailable();
  if (disabled) return disabled;

  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const preferences = await readNotificationPreferences(auth.user.id);
  return NextResponse.json({ preferences });
}

export async function PUT(request: Request): Promise<NextResponse> {
  const disabled = pushUnavailable();
  if (disabled) return disabled;

  const limited = enforceRateLimit(request, "notifications-save", MUTATION_RATE_LIMIT);
  if (limited) return limited;

  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(request, notificationPreferencesSchema);
  if (!body.ok) return body.response;

  const preferences = await saveNotificationPreferences(auth.user.id, body.data);
  return NextResponse.json({ preferences });
}
