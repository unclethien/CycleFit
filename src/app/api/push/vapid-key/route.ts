import { NextResponse } from "next/server";

import { requireApiUser } from "@/server/auth/middleware";
import { env } from "@/server/env";
import { apiError, enforceRateLimit } from "@/server/http/request";
import { pushUnavailable } from "@/server/push/availability";
import { PUBLIC_READ_RATE_LIMIT } from "@/server/http/rate-limit";

/**
 * The VAPID public key the browser needs to subscribe.
 *
 * Served rather than baked into the client bundle as a `NEXT_PUBLIC_`
 * variable, so rotating the pair is a restart and not a rebuild
 * (docs/TRUENAS_DEPLOYMENT.md "Environment reference"). The key is public by
 * definition — it is sent to the push service in the clear — but the endpoint
 * still needs a session, because an unauthenticated probe would otherwise
 * report which deployments have push switched on.
 */

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "push-vapid-key", PUBLIC_READ_RATE_LIMIT);
  if (limited) return limited;

  const disabled = pushUnavailable();
  if (disabled) return disabled;

  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  if (env.VAPID_PUBLIC_KEY === undefined) {
    // Unreachable through boot validation, which demands the pair when the
    // flag is on; answering plainly beats sending `undefined` as a key.
    return apiError("internal_error", "This deployment has no VAPID key configured.");
  }

  return NextResponse.json({ publicKey: env.VAPID_PUBLIC_KEY });
}
