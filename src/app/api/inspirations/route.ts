import { NextResponse } from "next/server";

import { requireApiUser } from "@/server/auth/middleware";
import { MUTATION_RATE_LIMIT } from "@/server/http/rate-limit";
import {
  apiError,
  enforceRateLimit,
  isPayloadTooLarge,
  parseJsonBody,
} from "@/server/http/request";
import {
  getInspirationList,
  submitInspirationSchema,
  submitInspirationUrl,
} from "@/server/services/inspirations";

import { inspirationRefusal } from "./refusals";

/**
 * `GET /api/inspirations` — the inbox, newest first.
 * `POST /api/inspirations` — one link in.
 *
 * A link the resolvers cannot fetch is a 201 with `needsUpload`, not an error:
 * the entry exists and the screen asks for the file. Only a URL we will not
 * touch at all — the wrong scheme, a host inside the network, a type we do not
 * serve — comes back as a refusal (docs/INSPIRATION_PIPELINE.md).
 */

export const dynamic = "force-dynamic";

export async function GET(): Promise<NextResponse> {
  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  return NextResponse.json({ inspirations: await getInspirationList(auth.user.id) });
}

export async function POST(request: Request): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "inspiration-submit", MUTATION_RATE_LIMIT);
  if (limited) return limited;

  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const body = await parseJsonBody(request, submitInspirationSchema);
  if (!body.ok) {
    if (isPayloadTooLarge(body.response)) return body.response;
    return apiError("bad_request", "That is not a link this endpoint accepts.");
  }

  const outcome = await submitInspirationUrl(auth.user.id, body.data.url);
  if (!outcome.ok) return inspirationRefusal(outcome.reason);

  return NextResponse.json({ inspiration: outcome.inspiration }, { status: 201 });
}
