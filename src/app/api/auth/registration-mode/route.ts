import { NextResponse } from "next/server";

import { isFirstUserBootstrap } from "@/server/auth/invites";
import { setupTokenRequired } from "@/server/auth/setup-token";
import { enforceRateLimit } from "@/server/http/request";
import { PUBLIC_READ_RATE_LIMIT } from "@/server/http/rate-limit";

/**
 * Tells the register screen whether this instance is still in first-user
 * bootstrap or now requires an invite, so the form can ask for a token only
 * when one is actually needed.
 *
 * Leaks exactly one bit — "does this instance have any users" — which is
 * already observable from whether registration succeeds. On an instance that
 * gates its empty window behind `SETUP_TOKEN` the answer is "not bootstrap":
 * the form then asks for a code, and the open-registration banner is not shown
 * to someone who could not use it.
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<NextResponse> {
  const limited = enforceRateLimit(
    request,
    "registration-mode",
    PUBLIC_READ_RATE_LIMIT,
  );
  if (limited) return limited;

  const bootstrap = (await isFirstUserBootstrap()) && !setupTokenRequired();
  return NextResponse.json({ bootstrap });
}
