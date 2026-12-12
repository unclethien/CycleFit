import "server-only";
import { NextResponse } from "next/server";
import type { z } from "zod";

import { env } from "@/server/env";
import type {
  REPEAT_NOT_CONFIRMED_CODE,
  SESSION_ALREADY_ACTIVE_CODE,
} from "@/lib/workouts/operations";

import {
  declaredLengthExceeds,
  discardBody,
  readBoundedBody,
} from "@/server/http/bounded-body";
import {
  checkRateLimit,
  clientKey,
  type RateLimitRule,
  ruleForKey,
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
  /**
   * A conflict with one specific way out, so a client can offer it: the start
   * of an already-finished plan day that did not say it meant a repeat. Still a
   * 409 on the wire.
   */
  | typeof REPEAT_NOT_CONFIRMED_CODE
  /**
   * A start refused because another workout is already open, usually on another
   * device. Still a 409 on the wire; the phone offers to open that workout or
   * discard this one.
   */
  | typeof SESSION_ALREADY_ACTIVE_CODE
  | "payload_too_large"
  /** A write whose body is neither JSON nor multipart. */
  | "unsupported_media_type"
  /**
   * A change to credentials that needs the person to prove who they are again.
   * Still a 403 on the wire; the client opens its confirmation step.
   */
  | "reauth_required"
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
  repeat_not_confirmed: 409,
  session_already_active: 409,
  payload_too_large: 413,
  unsupported_media_type: 415,
  reauth_required: 403,
  rate_limited: 429,
  internal_error: 500,
  unavailable: 503,
};

/** The HTTP status `apiError` answers a code with, for a body that reports one. */
export function apiErrorStatus(code: ApiErrorCode): number {
  return STATUS_BY_CODE[code];
}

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

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** What a request's `Sec-Fetch-Site` says about who sent it. */
const SAME_ORIGIN_FETCH_SITES = new Set(["same-origin", "none"]);

/** The origins a write may come from: the app's own, plus any the operator named. */
function allowedOrigins(): Set<string> {
  return new Set([new URL(env.APP_URL).origin, ...env.ALLOWED_ORIGINS]);
}

/**
 * Whether a body's media type is one the API reads: JSON, or multipart for the
 * two upload routes. A cross-site HTML form can only send urlencoded, multipart
 * or plain text, so refusing the rest closes the simplest forged write even
 * before the origin is looked at.
 */
function isAcceptedMediaType(contentType: string | null): boolean {
  const type = (contentType ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
  return type === "application/json" || type === "multipart/form-data";
}

/**
 * Whether the request's declared framing is one the API will not read.
 *
 * Judged by what the client wrote, never by how the bytes happened to travel: a
 * `Content-Type` that is not JSON or multipart is refused, and so is a body of
 * known size (`Content-Length` above zero) that names no type at all. A
 * `Transfer-Encoding` says nothing here. A proxy may forward a bodiless POST or
 * DELETE as chunked, and a cross-site form that carries a body always names a
 * type, so framing alone would refuse the app's own bodiless writes through a
 * tunnel while catching nothing the type does not.
 */
function declaresUnacceptedBody(request: Request): boolean {
  const contentType = request.headers.get("content-type")?.trim() ?? "";
  if (contentType !== "") return !isAcceptedMediaType(contentType);

  return Number(request.headers.get("content-length") ?? 0) > 0;
}

/**
 * Refuses a state-changing request that did not come from this app.
 *
 * The session cookie is `SameSite=Lax`, which a sibling subdomain or a forged
 * top-level form post can still ride on. So a write must say it is
 * same-origin: `Sec-Fetch-Site`, which a browser sets and a page cannot
 * override, must not be cross-site or same-site; an `Origin` header, when
 * present, must be the app's own (or one the operator allowed); and a declared
 * body type must be JSON or multipart. A request with neither header is not a
 * browser navigation at all (the service worker's replay and the app's own
 * fetches carry them, a script or a test may not), and falls through to the
 * content-type and session checks.
 *
 * Reads are never refused here: they change nothing.
 */
export function rejectUnsafeMutation(request: Request): NextResponse | null {
  if (!MUTATING_METHODS.has(request.method)) return null;

  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite !== null && !SAME_ORIGIN_FETCH_SITES.has(fetchSite)) {
    return apiError("forbidden", "This request did not come from CycleFit.");
  }

  const origin = request.headers.get("origin");
  if (origin !== null && !allowedOrigins().has(origin)) {
    return apiError("forbidden", "This request did not come from CycleFit.");
  }

  if (declaresUnacceptedBody(request)) {
    return apiError(
      "unsupported_media_type",
      "Send the request body as JSON or multipart form data.",
    );
  }

  return null;
}

/**
 * Applies a rate-limit rule, returning a 429 response when the caller is over
 * budget and `null` when the request may proceed.
 *
 * This is the first line of every handler, so the cross-site check for writes
 * rides with it: a handler that limits its callers also refuses a forged write,
 * and a test walks the route files to hold every write handler to that.
 */
export function enforceRateLimit(
  request: Request,
  scope: string,
  rule: RateLimitRule,
): NextResponse | null {
  const unsafe = rejectUnsafeMutation(request);
  if (unsafe) return unsafe;

  const key = clientKey(
    request,
    scope,
    env.TRUSTED_PROXY_HOPS,
    env.TRUST_CF_CONNECTING_IP,
  );
  const result = checkRateLimit(key, ruleForKey(key, rule));

  return result.ok ? null : rateLimited(result.retryAfterSeconds);
}

function rateLimited(retryAfterSeconds: number): NextResponse {
  return apiError("rate_limited", "Too many requests. Try again shortly.", {
    headers: { "Retry-After": String(retryAfterSeconds) },
  });
}

function payloadTooLarge(headers?: Record<string, string>): NextResponse {
  return apiError(
    "payload_too_large",
    "Request body is too large.",
    headers ? { headers } : undefined,
  );
}

/**
 * Whether a `parseJsonBody` refusal was the size cap rather than the content.
 *
 * For a route that answers a body it cannot use in its own words: a 400 tells
 * the client to fix the fields, a 413 that the request can never succeed at
 * this size, so the second must reach the client as it was issued.
 */
export function isPayloadTooLarge(response: Response): boolean {
  return response.status === STATUS_BY_CODE.payload_too_large;
}

export type ParsedBody<T> =
  { ok: true; data: T } | { ok: false; response: NextResponse };

/**
 * Reads a JSON body under a size cap and validates it with a Zod schema.
 *
 * The cap is enforced on the bytes as they arrive (`readBoundedBody`): the
 * stream is cancelled at the first chunk that would cross it, and only a body
 * already known to fit is decoded and parsed. `Content-Length` is consulted
 * only to refuse early — it is caller-supplied and can lie in either direction,
 * so a small declaration is still counted and a missing one changes nothing.
 * The bound is on what this process retains, copies and asks for; the one chunk
 * the runtime had already read when the cap was crossed is outside any
 * application reader's control.
 *
 * How each 413 reaches the client differs. A declared oversize is answered
 * before a byte is read and arrives intact on a connection that stays alive —
 * though the server still reads and discards the declared body afterwards.
 * An overflow found mid-stream is answered with `Connection: close`, because
 * the rest of that body is left unread on the connection; a client still
 * uploading at that point may see the connection reset instead of the 413.
 * A refusal by `byteLimitForBody` read the whole body and is an ordinary 413.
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
  if (declaredLengthExceeds(request.headers, maxBytes)) {
    discardBody(request.body, maxBytes);
    return { ok: false, response: payloadTooLarge() };
  }

  const read = await readBoundedBody(request.body, maxBytes);
  if (!read.ok) {
    return {
      ok: false,
      response:
        // Reading stopped partway, so the rest of this body is still on the
        // connection and nothing will read it: kept alive, the next request
        // on it would hang until the server's keep-alive timeout reset it.
        // Closing costs one reconnect and keeps a pooling proxy from handing
        // that dead connection to someone else's request.
        read.reason === "too_large"
          ? payloadTooLarge({ Connection: "close" })
          : apiError("bad_request", "Could not read body."),
    };
  }

  // The same decoding `request.text()` applied: UTF-8, a leading BOM dropped,
  // malformed sequences replaced rather than thrown. Decoded once, over the
  // whole body, so a code point split across two chunks arrives intact.
  const raw = new TextDecoder().decode(read.bytes);

  let parsedJson: unknown;
  try {
    parsedJson = raw.trim() === "" ? {} : (JSON.parse(raw) as unknown);
  } catch {
    return { ok: false, response: apiError("bad_request", "Body is not valid JSON.") };
  }

  // A shared endpoint may accept a larger start tree while retaining the
  // ordinary mutation limit, including whitespace and keys the schema strips.
  // Measured on the wire bytes, not the decoded string, so it is the same
  // quantity the stream cap counted. The kind that picks the limit is a field
  // inside the JSON, so this can only run after the whole body is parsed: on
  // such an endpoint every body may cost up to `maxBytes` of reading before a
  // smaller limit is known to apply.
  if (byteLimitForBody && read.bytes.byteLength > byteLimitForBody(parsedJson)) {
    return { ok: false, response: payloadTooLarge() };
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
