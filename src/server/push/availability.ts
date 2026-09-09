import "server-only";
import type { NextResponse } from "next/server";

import { env } from "@/server/env";
import { apiError } from "@/server/http/request";

/**
 * The one place a push route asks whether this deployment has push at all.
 *
 * `not_found` rather than `unavailable`: with `ENABLE_PUSH` false there is no
 * notification feature to be temporarily out of order, and a client that
 * probes these paths should learn nothing about a capability the operator
 * chose not to run. The settings section is hidden by the same flag, so a
 * legitimate client never reaches this.
 */
export function pushUnavailable(): NextResponse | null {
  if (env.ENABLE_PUSH) return null;
  return apiError("not_found", "Notifications are not enabled on this deployment.");
}
