import "server-only";
import { NextResponse } from "next/server";
import type { z } from "zod";

import { env } from "@/server/env";

import {
  checkRateLimit,
  clientKey,
  peekRateLimit,
  type RateLimitRule,
} from "@/server/http/rate-limit";

/**
 * Route Handler boundary helpers (ARCHITECTURE.md: "route handlers stay thin
 * (parse → authz → service → response)"; `unknown` + Zod at every untrusted
 * boundary).
 */

/**
 * Body-size cap for JSON endpoints (ARCHITECTURE.md "Auth": request-size limits
 * in MVP because the deployment is publicly reachable). 64 KiB comfortably
 * holds a WebAuthn response or a batch of queued set logs; anything larger on
 * these endpoints is a mistake or an attack.
 */
export const MAX_JSON_BODY_BYTES = 64 * 1024;

export type ApiErrorCode =
  | "bad_request"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "payload_too_large"
  | "rate_limited"
  | "internal_error"
  /**
   * A capability this deployment has switched off, not a fault. Semantic
   * search returns it when ENABLE_EMBEDDINGS is false so the client can hide
   * the affordance instead of surfacing an error — the flag defaults to false
   * and is pinned false for e2e, making this the common path, not the edge.
   */
  | "unavailable";

const STATUS_BY_CODE: Record<ApiErrorCode, number> = {
  bad_request: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  payload_too_large: 413,
  rate_limited: 429,
  internal_error: 500,
  unavailable: 503,
};

export function apiError(
  code: ApiErrorCode,
  message: string,
  init?: { headers?: Record<string, string>; details?: unknown },
): NextResponse {
  return NextResponse.json(
    { error: { code, message, ...(init?.details ? { details: init.details } : {}) } },
    {
      status: STATUS_BY_CODE[code],
      ...(init?.headers ? { headers: init.headers } : {}),
    },
  );
}

/**
 * Applies a rate-limit rule, returning a 429 response when the caller is over
 * budget and `null` when the request may proceed.
 */
export function enforceRateLimit(
  request: Request,
  scope: string,
  rule: RateLimitRule,
): NextResponse | null {
  const result = checkRateLimit(
    clientKey(request, scope, env.TRUSTED_PROXY_HOPS),
    rule,
  );

  return result.ok ? null : rateLimited(result.retryAfterSeconds);
}

/**
 * The same 429 for a key the route computed itself, such as the account a
 * sign-in names rather than the address it came from.
 *
 * Reports the window without spending it: the rules this serves count failures,
 * and the route records those itself with `checkRateLimit` once it knows the
 * attempt failed.
 */
export function enforceRateLimitKey(
  key: string,
  rule: RateLimitRule,
): NextResponse | null {
  const result = peekRateLimit(key, rule);

  return result.ok ? null : rateLimited(result.retryAfterSeconds);
}

function rateLimited(retryAfterSeconds: number): NextResponse {
  return apiError("rate_limited", "Too many requests. Try again shortly.", {
    headers: { "Retry-After": String(retryAfterSeconds) },
  });
}

export type ParsedBody<T> =
  { ok: true; data: T } | { ok: false; response: NextResponse };

/**
 * Reads a JSON body under a size cap and validates it with a Zod schema.
 *
 * The cap is checked against the actual bytes read, not just `Content-Length`,
 * because that header is caller-supplied and can lie.
 *
 * An absent body reads as `{}` rather than as malformed JSON. An endpoint whose
 * input is entirely optional should accept "do the thing" with nothing to say,
 * and for every other schema the empty object still fails validation — with the
 * fields it wanted named, which is the more useful of the two errors anyway.
 */
export async function parseJsonBody<S extends z.ZodType>(
  request: Request,
  schema: S,
  maxBytes: number = MAX_JSON_BODY_BYTES,
  byteLimitForBody?: (body: unknown) => number,
): Promise<ParsedBody<z.infer<S>>> {
  const declaredLength = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    return {
      ok: false,
      response: apiError("payload_too_large", "Request body is too large."),
    };
  }

  let raw: string;
  try {
    raw = await request.text();
  } catch {
    return { ok: false, response: apiError("bad_request", "Could not read body.") };
  }

  if (Buffer.byteLength(raw, "utf8") > maxBytes) {
    return {
      ok: false,
      response: apiError("payload_too_large", "Request body is too large."),
    };
  }

  let parsedJson: unknown;
  try {
    parsedJson = raw.trim() === "" ? {} : (JSON.parse(raw) as unknown);
  } catch {
    return { ok: false, response: apiError("bad_request", "Body is not valid JSON.") };
  }

  // A shared endpoint may accept a larger start tree while retaining the
  // ordinary mutation limit, including whitespace and keys the schema strips.
  if (
    byteLimitForBody &&
    Buffer.byteLength(raw, "utf8") > byteLimitForBody(parsedJson)
  ) {
    return {
      ok: false,
      response: apiError("payload_too_large", "Request body is too large."),
    };
  }

  const result = schema.safeParse(parsedJson);
  if (!result.success) {
    return {
      ok: false,
      response: apiError("bad_request", "Request body failed validation.", {
        details: result.error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        })),
      }),
    };
  }

  return { ok: true, data: result.data };
}
