import { NextResponse } from "next/server";

import { createCustomExerciseSchema } from "@/lib/exercises/custom-exercise";
import { parseExerciseListParams } from "@/lib/exercises/list-params";
import { requireApiUser } from "@/server/auth/middleware";
import { MUTATION_RATE_LIMIT } from "@/server/http/rate-limit";
import { apiError, enforceRateLimit, parseJsonBody } from "@/server/http/request";
import { createCustomExercise } from "@/server/repositories/exercises";
import { countKnownSlugs } from "@/server/repositories/taxonomy";
import { searchExercises } from "@/server/services/exercise-search";

/**
 * `GET /api/exercises` — the exercise library's paginated list.
 *
 * Backs the TanStack Table's manual pagination/sorting/filtering
 * (docs/FRONTEND_DATA_ARCHITECTURE.md §5): the table's state becomes the query
 * key, the query key becomes this request's params, and the params become real
 * LIMIT/OFFSET/ORDER BY/WHERE in the repository. Nothing here loads the
 * catalog to filter it in memory, which ARCHITECTURE.md forbids outright at
 * 3,240 rows.
 */

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<NextResponse> {
  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const parsed = parseExerciseListParams(new URL(request.url).searchParams);

  if (!parsed.ok) {
    return apiError("bad_request", "Invalid list parameters.", {
      details: parsed.issues,
    });
  }

  const result = await searchExercises(parsed.params, auth.user.id);

  if (!result.ok) {
    return apiError("bad_request", result.message);
  }

  return NextResponse.json(result.result);
}

/**
 * `POST /api/exercises` — the write behind the create-custom-exercise form.
 *
 * Re-validates with the same schema the form used, per
 * FRONTEND_DATA_ARCHITECTURE.md §6: the client copy is a convenience for the
 * person typing, never the check that matters.
 */
export async function POST(request: Request): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "exercise-create", MUTATION_RATE_LIMIT);
  if (limited) return limited;

  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(request, createCustomExerciseSchema);
  if (!body.ok) return body.response;

  // Same reasoning as the list endpoint's slug pre-check: an unrecognised slug
  // and a slug that exists but links nothing are indistinguishable once the row
  // is written, and the first one silently produces an exercise with fewer
  // muscles attached than the user selected.
  const unknown = await firstUnknownTaxonomy(body.data);
  if (unknown) return apiError("bad_request", `Unknown ${unknown} value.`);

  const created = await createCustomExercise({
    name: body.data.name,
    modality: body.data.modality,
    muscleSlugs: body.data.muscleSlugs,
    equipmentSlugs: body.data.equipmentSlugs,
    assisted: body.data.assisted,
    // Load-bearing: a null `created_by` is what the importer reads as "this row
    // is mine", so an exercise saved without it is overwritten by the next
    // catalog import.
    createdBy: auth.user.id,
  });

  if (!created.ok) {
    return apiError("conflict", "An exercise with that name already exists.", {
      details: { slug: created.slug },
    });
  }

  return NextResponse.json({ slug: created.slug, id: created.id }, { status: 201 });
}

/** Names the first taxonomy whose selected slugs are not all real, if any. */
async function firstUnknownTaxonomy(input: {
  muscleSlugs: string[];
  equipmentSlugs: string[];
}): Promise<"muscle" | "equipment" | null> {
  const checks = [
    { table: "muscles", label: "muscle", slugs: input.muscleSlugs },
    { table: "equipment", label: "equipment", slugs: input.equipmentSlugs },
  ] as const;

  const pending = checks.filter((check) => check.slugs.length > 0);
  const counts = await Promise.all(
    pending.map((check) => countKnownSlugs(check.table, [...check.slugs])),
  );

  for (const [index, check] of pending.entries()) {
    if ((counts[index] ?? 0) !== check.slugs.length) return check.label;
  }

  return null;
}
