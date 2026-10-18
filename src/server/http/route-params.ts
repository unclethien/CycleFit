import "server-only";
import type { NextResponse } from "next/server";
import { z } from "zod";

import { apiError } from "@/server/http/request";

/**
 * Dynamic route segments that are row ids.
 *
 * A segment that is not a uuid cannot name a row, and handing it to Postgres
 * ends in an "invalid input syntax for type uuid" error and a 500 — noise in
 * the logs and a different answer from a well-formed id nobody owns. Checked at
 * the boundary instead, so both are the same 404.
 */

const uuid = z.uuid();

export type UuidParams<K extends string> =
  { ok: true; value: Record<K, string> } | { ok: false; response: NextResponse };

/**
 * Awaits a route's `params` and requires every segment to be a uuid.
 *
 * ```ts
 * const params = await uuidParams(context.params);
 * if (!params.ok) return params.response;
 * const { cycleId } = params.value;
 * ```
 */
export async function uuidParams<K extends string>(
  params: Promise<Record<K, string>>,
): Promise<UuidParams<K>> {
  const value = await params;

  for (const segment of Object.values<string>(value)) {
    if (!uuid.safeParse(segment).success) {
      return { ok: false, response: apiError("not_found", "Not found.") };
    }
  }

  return { ok: true, value };
}
