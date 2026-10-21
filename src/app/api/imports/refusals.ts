import { NextResponse } from "next/server";

import { apiError, type ApiErrorCode } from "@/server/http/request";

/**
 * The importer's refusals, as one status table.
 *
 * The reason travels in the body beside the usual error envelope because the
 * screen has a different next step for each: pick the right file, you already
 * uploaded this one, that file has no rows, that name has to be answered. The
 * status still comes from `apiError`, so there is no private copy of the
 * code-to-status mapping to drift.
 */

const STATUS: Record<string, ApiErrorCode> = {
  unknown_format: "bad_request",
  unsupported_type: "bad_request",
  empty: "bad_request",
  unknown_exercise: "bad_request",
  unknown_taxonomy: "bad_request",
  unknown_name: "bad_request",
  already_imported: "conflict",
  slug_taken: "conflict",
  too_many_rows: "conflict",
  not_found: "not_found",
  too_large: "payload_too_large",
  changed: "conflict",
  run_failed: "conflict",
  answered_differently: "conflict",
};

const MESSAGES: Record<string, string> = {
  unknown_format: "That file is not an export this app knows how to read.",
  unsupported_type: "That file is not a CSV export.",
  empty: "That file has a header and no workouts.",
  unknown_exercise: "That exercise does not exist.",
  unknown_taxonomy: "One of those muscles or pieces of equipment does not exist.",
  unknown_name: "That name is not waiting on an answer in this import.",
  already_imported: "You have already imported that file.",
  slug_taken: "An exercise with that name already exists in your library.",
  too_many_rows: "That file has more rows than an import accepts.",
  not_found: "That import does not exist.",
  too_large: "That file is larger than an import accepts.",
  changed:
    "This import changed since you opened it. Check the numbers and confirm again.",
  run_failed:
    "That import did not finish, so its names cannot be answered. Discard it and send the file again.",
  answered_differently:
    "That weight was already answered another way. Reading this import again.",
};

/** A refusal response: the reason, the code and a sentence about it. */
export function importRefusal(reason: string): NextResponse {
  const code = STATUS[reason] ?? "bad_request";
  const message = MESSAGES[reason] ?? "That request was refused.";
  const { status } = apiError(code, message);

  return NextResponse.json({ reason, error: { code, message } }, { status });
}
