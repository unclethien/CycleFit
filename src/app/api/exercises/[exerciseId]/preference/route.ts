import { NextResponse } from "next/server";
import { z } from "zod";

import {
  exercisePreferenceUpdateSchema,
  mergePreferenceFlags,
} from "@/lib/exercises/preference";
import { requireApiUser } from "@/server/auth/middleware";
import { db } from "@/server/db/client";
import { MUTATION_RATE_LIMIT } from "@/server/http/rate-limit";
import {
  apiError,
  enforceRateLimit,
  isPayloadTooLarge,
  parseJsonBody,
} from "@/server/http/request";
import { findExerciseNamesByIds } from "@/server/repositories/exercises";
import { readOne, setFlags } from "@/server/repositories/user-exercise-preferences";

/**
 * `PUT /api/exercises/[exerciseId]/preference` — "Favourite" and "Not for me".
 *
 * The user's own verdict on a movement, and the only way either flag is ever
 * written. It never widens what the app may plan: a dislike removes an exercise
 * from what the review may offer and brings a rotation forward, a favourite
 * holds one back, and neither can put an exercise the pool refused into a plan.
 *
 * A PUT rather than a PATCH even though the body is a partial: the resource is
 * one row with two flags, and the answer is the whole stored verdict, so a
 * second press cannot leave the screen holding half of it. The press is merged
 * onto the stored row rather than replacing it, because the screen sends the
 * button that moved and nothing else.
 */

export const dynamic = "force-dynamic";

export async function PUT(
  request: Request,
  context: { params: Promise<{ exerciseId: string }> },
): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "exercise-preference", MUTATION_RATE_LIMIT);
  if (limited) return limited;

  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(request, exercisePreferenceUpdateSchema);
  if (!body.ok) {
    if (isPayloadTooLarge(body.response)) return body.response;
    return apiError("bad_request", "That is not a preference this endpoint accepts.");
  }

  const { exerciseId } = await context.params;

  // Shape first, existence second. An id that is not a uuid must not reach a
  // query whose column is one: Postgres would answer with a type error, which
  // is a 500 for what is really a mistyped link.
  if (!z.uuid().safeParse(exerciseId).success) {
    return apiError("not_found", "There is no such exercise.");
  }

  // The id comes from a URL, so its existence is a question rather than an
  // assumption: a preference row for an exercise nobody can see would be
  // written once and never read, and the foreign key would refuse it anyway.
  // Another person's private exercise answers exactly as a missing one does.
  const [exercise] = await findExerciseNamesByIds([exerciseId], auth.user.id);
  if (!exercise) return apiError("not_found", "There is no such exercise.");

  const stored = (await readOne(auth.user.id, exerciseId)) ?? {
    favorite: false,
    disliked: false,
  };

  const preference = await setFlags(db, {
    userId: auth.user.id,
    exerciseId,
    ...mergePreferenceFlags(stored, body.data),
  });

  return NextResponse.json({
    preference: {
      exerciseId: preference.exerciseId,
      favorite: preference.favorite,
      disliked: preference.disliked,
    },
  });
}
