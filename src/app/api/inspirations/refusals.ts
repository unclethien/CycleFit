import { NextResponse } from "next/server";

import { apiError, type ApiErrorCode } from "@/server/http/request";

/**
 * The inbox's refusals, as one status table.
 *
 * The reason travels in the body beside the usual error envelope because the
 * screen has a different next step for each one — pick another link, attach a
 * smaller file, choose a different name — and parsing prose to work out which
 * would be worse than saying it. The status still comes from `apiError`, so
 * there is no private copy of the code-to-status mapping to drift.
 */

const STATUS: Record<string, ApiErrorCode> = {
  not_http: "bad_request",
  private_host: "bad_request",
  unsupported_type: "bad_request",
  unreachable: "bad_request",
  unknown_taxonomy: "bad_request",
  slug_taken: "conflict",
  already_decided: "conflict",
  processing: "conflict",
  too_many_candidates: "conflict",
  not_found: "not_found",
  too_large: "payload_too_large",
};

const MESSAGES: Record<string, string> = {
  not_http: "That is not an http or https link.",
  private_host: "That link points inside the network, so it was not fetched.",
  unsupported_type: "That file type is not one the inbox can store.",
  unreachable: "That link could not be reached.",
  too_large: "That file is larger than the inbox accepts.",
  not_found: "That inbox entry does not exist.",
  slug_taken: "An exercise with that name already exists in your library.",
  already_decided: "That candidate has already been decided.",
  processing: "That clip is being analysed right now. Try again in a minute.",
  too_many_candidates: "That entry already has as many candidates as it can hold.",
  unknown_taxonomy: "One of those muscles or pieces of equipment does not exist.",
};

/** A refusal response: the reason, the code and a sentence about it. */
export function inspirationRefusal(reason: string): NextResponse {
  const code = STATUS[reason] ?? "bad_request";
  const message = MESSAGES[reason] ?? "That request was refused.";
  const { status } = apiError(code, message);

  return NextResponse.json({ reason, error: { code, message } }, { status });
}
