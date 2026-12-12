import { requireApiUser } from "@/server/auth/middleware";
import { checkQuota, type RateLimitRule } from "@/server/http/rate-limit";
import { apiError } from "@/server/http/request";
import { buildWorkoutExport } from "@/server/services/workout-export";

/**
 * `GET /api/settings/export/workouts` — the signed-in owner's workout history
 * as one CSV file: one row per set performed in a finished or abandoned
 * workout (docs/WORKOUT_EXPORT.md).
 *
 * The whole body is built before anything is sent, so a read that fails is a
 * 500 with the usual JSON error and never a file that stops part way. Only the
 * session's own user is read; nothing in the request names whose history it is.
 *
 * Limited per user rather than per address, because the cost is the user's
 * whole history read and written out, and a stolen session or a stuck client
 * should not be able to repeat that freely from any number of addresses. A
 * person downloading their history needs one, perhaps a second after a failed
 * save.
 */

export const dynamic = "force-dynamic";

const EXPORT_RATE_LIMIT: RateLimitRule = { limit: 3, windowMs: 60_000 };

export async function GET(): Promise<Response> {
  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const quota = checkQuota(`workout-export:${auth.user.id}`, EXPORT_RATE_LIMIT);
  if (!quota.ok) {
    return apiError(
      "rate_limited",
      "You have downloaded your history several times just now. Try again in a minute.",
      { headers: { "Retry-After": String(quota.retryAfterSeconds) } },
    );
  }

  let file: Awaited<ReturnType<typeof buildWorkoutExport>>;
  try {
    file = await buildWorkoutExport(auth.user.id);
  } catch (error) {
    console.error("The workout history export could not be built.", error);
    return apiError(
      "internal_error",
      "Your history could not be read just now. Nothing was downloaded; try again in a moment.",
    );
  }

  return new Response(file.csv, {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${file.filename}"`,
      "Cache-Control": "no-store",
    },
  });
}
