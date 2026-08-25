import { NextResponse } from "next/server";

import { parseExerciseListParams } from "@/lib/exercises/list-params";
import { requireApiUser } from "@/server/auth/middleware";
import { apiError } from "@/server/http/request";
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

  const result = await searchExercises(parsed.params);

  if (!result.ok) {
    return apiError("bad_request", result.message);
  }

  return NextResponse.json(result.result);
}
