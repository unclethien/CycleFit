import { NextResponse } from "next/server";
import { z } from "zod";

import { requireApiUser } from "@/server/auth/middleware";
import { SEMANTIC_SEARCH_RATE_LIMIT } from "@/server/http/rate-limit";
import { apiError, enforceRateLimit } from "@/server/http/request";
import { semanticSearchExercises } from "@/server/services/exercise-search";

/**
 * `GET /api/exercises/search` — semantic neighbours via pgvector cosine.
 *
 * Sits behind an ENABLE_EMBEDDINGS capability check and answers 503
 * `unavailable` when the capability is off, rather than 500-ing or quietly
 * degrading to name matching. That flag is false by default and pinned false
 * for e2e, so 503 is the ordinary path here — a client that cannot tell "off"
 * from "broken" would either show a permanent error or advertise semantic
 * search that silently is not one.
 *
 * Structured name/alias matching stays available on /api/exercises?q=, which
 * needs no embeddings at all.
 */

export const dynamic = "force-dynamic";

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;

const searchQuerySchema = z.object({
  q: z.string().trim().min(1).max(200),
  limit: z.coerce.number().int().min(1).max(MAX_LIMIT).default(DEFAULT_LIMIT),
});

export async function GET(request: Request): Promise<NextResponse> {
  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const limited = enforceRateLimit(
    request,
    "exercise-search",
    SEMANTIC_SEARCH_RATE_LIMIT,
  );
  if (limited) return limited;

  const searchParams = new URL(request.url).searchParams;
  const raw: Record<string, unknown> = {};
  const query = searchParams.get("q");
  const limit = searchParams.get("limit");
  if (query !== null) raw.q = query;
  if (limit !== null && limit !== "") raw.limit = limit;

  const parsed = searchQuerySchema.safeParse(raw);

  if (!parsed.success) {
    return apiError("bad_request", "Invalid search parameters.", {
      details: parsed.error.issues.map((issue) => ({
        path: issue.path.join("."),
        message: issue.message,
      })),
    });
  }

  const result = await semanticSearchExercises({
    query: parsed.data.q,
    limit: parsed.data.limit,
    viewerId: auth.user.id,
    // Propagates a client disconnect through to the embedding fetch, so an
    // abandoned search does not keep occupying the endpoint's queue.
    signal: request.signal,
  });

  if (!result.ok) {
    // Only `disabled` is a capability this deployment chose not to offer.
    // `misconfigured` and `upstream` are genuine faults, and answering them
    // with the same 503 the client reads as "feature not offered here" would
    // make a real outage indistinguishable from intended behaviour — the
    // client would quietly hide semantic search instead of surfacing that it
    // is broken, and nothing watching status codes would ever see it.
    if (result.reason === "disabled") {
      return apiError("unavailable", result.message, {
        details: { reason: result.reason },
      });
    }

    // The cause names the endpoints that were tried, so it goes to the server
    // log and never into the response body.
    console.error(
      `[exercises/search] ${result.reason}: ${result.detail ?? "no detail"}`,
    );

    return apiError("internal_error", result.message, {
      details: { reason: result.reason },
    });
  }

  return NextResponse.json({ rows: result.rows, model: result.model });
}
