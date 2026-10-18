import { NextResponse } from "next/server";

import { requireApiUser } from "@/server/auth/middleware";
import { listPasskeys } from "@/server/auth/passkeys";
import { enforceRateLimit } from "@/server/http/request";
import { PUBLIC_READ_RATE_LIMIT } from "@/server/http/rate-limit";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "passkeys-read", PUBLIC_READ_RATE_LIMIT);
  if (limited) return limited;

  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  return NextResponse.json({ passkeys: await listPasskeys(auth.user.id) });
}
