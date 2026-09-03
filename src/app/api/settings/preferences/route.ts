import { NextResponse } from "next/server";

import { preferencesSchema } from "@/lib/settings/preferences";
import { requireApiUser } from "@/server/auth/middleware";
import { MUTATION_RATE_LIMIT } from "@/server/http/rate-limit";
import { apiError, enforceRateLimit, parseJsonBody } from "@/server/http/request";
import {
  findPreferences,
  savePreferences,
  UnknownSlugError,
} from "@/server/repositories/profile";
import { listEquipment } from "@/server/repositories/taxonomy";

/**
 * The settings screen's read and write.
 *
 * `GET` returns the current preferences alongside the equipment catalog the
 * picker renders from. `PUT` replaces every field in one transaction — the same
 * idempotent shape as onboarding, and the same equipment writer underneath it,
 * so the two screens cannot disagree about what "the user's equipment" means.
 */

export const dynamic = "force-dynamic";

export async function GET(): Promise<NextResponse> {
  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const [preferences, equipment] = await Promise.all([
    findPreferences(auth.user.id),
    listEquipment(),
  ]);

  // The row is created at registration, so its absence means the user was
  // deleted between the auth check and this read.
  if (!preferences) return apiError("not_found", "That profile no longer exists.");

  return NextResponse.json({ preferences, equipment });
}

export async function PUT(request: Request): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "preferences-save", MUTATION_RATE_LIMIT);
  if (limited) return limited;

  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(request, preferencesSchema);
  if (!body.ok) return body.response;

  try {
    await savePreferences(auth.user.id, body.data);
    // The parsed body is what was stored (slugs de-duplicated and sorted), so
    // the caller can prime its cache without a second read.
    return NextResponse.json({ preferences: body.data });
  } catch (error) {
    if (error instanceof UnknownSlugError) {
      return apiError("bad_request", error.message, { details: error.slugs });
    }
    throw error;
  }
}
