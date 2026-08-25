import { NextResponse } from "next/server";

import { isFirstUserBootstrap } from "@/server/auth/invites";

/**
 * Tells the register screen whether this instance is still in first-user
 * bootstrap or now requires an invite, so the form can ask for a token only
 * when one is actually needed.
 *
 * Leaks exactly one bit — "does this instance have any users" — which is
 * already observable from whether registration succeeds.
 */
export const dynamic = "force-dynamic";

export async function GET(): Promise<NextResponse> {
  return NextResponse.json({ bootstrap: await isFirstUserBootstrap() });
}
