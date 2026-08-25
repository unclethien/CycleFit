import { NextResponse } from "next/server";
import { z } from "zod";

import { requireApiAdmin } from "@/server/auth/middleware";
import { createInvite, listInvites } from "@/server/auth/invites";
import { env } from "@/server/env";
import { MUTATION_RATE_LIMIT } from "@/server/http/rate-limit";
import { enforceRateLimit, parseJsonBody } from "@/server/http/request";

export const dynamic = "force-dynamic";

const createSchema = z.object({
  label: z.string().trim().min(1).max(60).optional(),
});

export async function GET(): Promise<NextResponse> {
  const auth = await requireApiAdmin();
  if (!auth.ok) return auth.response;

  // Summaries only — the token itself was never stored, so it cannot be listed.
  return NextResponse.json({ invites: await listInvites() });
}

export async function POST(request: Request): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "invite-create", MUTATION_RATE_LIMIT);
  if (limited) return limited;

  const auth = await requireApiAdmin();
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(request, createSchema);
  if (!body.ok) return body.response;

  const invite = await createInvite(
    auth.user.id,
    ...(body.data.label ? ([body.data.label] as const) : ([] as const)),
  );

  return NextResponse.json({
    id: invite.id,
    expiresAt: invite.expiresAt,
    // Shown exactly once. There is no way to retrieve it later, by design.
    inviteUrl: `${env.APP_URL}/register?invite=${encodeURIComponent(invite.token)}`,
  });
}
