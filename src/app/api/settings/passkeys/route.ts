import { NextResponse } from "next/server";

import { requireApiUser } from "@/server/auth/middleware";
import { listPasskeys } from "@/server/auth/passkeys";

export const dynamic = "force-dynamic";

export async function GET(): Promise<NextResponse> {
  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  return NextResponse.json({ passkeys: await listPasskeys(auth.user.id) });
}
