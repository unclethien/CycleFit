import { NextResponse } from "next/server";

import { destroySession } from "@/server/auth/session";
import { enforceRateLimit } from "@/server/http/request";
import { MUTATION_RATE_LIMIT } from "@/server/http/rate-limit";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "auth-logout", MUTATION_RATE_LIMIT);
  if (limited) return limited;

  await destroySession();
  return NextResponse.json({ ok: true });
}
