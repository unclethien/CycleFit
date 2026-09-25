import { NextResponse } from "next/server";

import {
  MAX_IMPORT_FILE_BYTES,
  workoutImportFilterSchema,
  workoutImportUnitSchema,
  type WorkoutImportFilter,
  type WorkoutImportUnit,
} from "@/lib/imports/contract";
import { entryUnitFor } from "@/lib/workouts/load-units";
import { requireApiUser } from "@/server/auth/middleware";
import {
  readMultipartUpload,
  uploadRefusalResponse,
  type MultipartUploadSpec,
} from "@/server/http/multipart-upload";
import { MUTATION_RATE_LIMIT } from "@/server/http/rate-limit";
import { apiError, enforceRateLimit } from "@/server/http/request";
import { findProfileSnapshotSettings } from "@/server/repositories/profile";
import {
  listWorkoutImports,
  readWorkoutImport,
  startWorkoutImport,
} from "@/server/services/workout-import";
import { resolveTimeZone } from "@/server/time/zone";

import { importRefusal } from "../refusals";

/**
 * `GET /api/imports/workouts?filter=pending|recent&cursor=…` — the signed-in
 * owner's workout-history runs, newest first, twenty to a page:
 * `{ runs, nextCursor }`. `pending` is every run with a row still waiting on a
 * name, whatever its status; `recent` is every run. It is how an import is
 * found again to be resumed, so each run is a summary and the run's own
 * endpoint stays the one that answers what it read.
 *
 * `cursor` is the opaque `nextCursor` of the page before. One the service
 * cannot verify — malformed, edited, another account's, or the other filter's —
 * is a 400, never a driver error.
 *
 * `POST /api/imports/workouts` — the export file, as multipart form data.
 *
 * Not JSON: the body helper caps a request at 64 KiB, and a five-megabyte CSV
 * is what this endpoint exists for. The form carries `file` and an optional
 * `unit` saying which unit the file's numbers are in — an export with no unit
 * column does not say, and reading pounds as kilograms would double every load
 * in the person's history.
 *
 * The body is read as a stream (`readMultipartUpload`): the file's type is
 * decided from its part headers before a byte of it is kept, and its bytes are
 * counted against the cap as they arrive, so an oversized upload costs a 413 at
 * the chunk that crosses rather than the whole file. Only `file` and `unit` may
 * appear, each at most once. The zone is the
 * user's own profile zone rather than anything the client sends: the file's
 * times are local wall-clock, and which day they land on decides which cycle,
 * which week and which streak they belong to.
 */

export const dynamic = "force-dynamic";

/**
 * What a browser sends for a `.csv`, across platforms, as the parser reports
 * it: lower-cased with its parameters dropped. A part with no Content-Type at
 * all arrives as `text/plain` — the empty `File.type` this list used to hold —
 * so a browser that knows no type for the file is still accepted.
 */
const CSV_TYPES: ReadonlySet<string> = new Set([
  "text/csv",
  "application/csv",
  "text/comma-separated-values",
  "application/vnd.ms-excel",
  "text/plain",
]);

function isCsvUpload(mimeType: string, filename: string): boolean {
  if (CSV_TYPES.has(mimeType)) return true;

  // A name is the fallback, not the rule: Android and some desktop browsers
  // report `application/octet-stream` for a file they have no handler for.
  return filename.toLowerCase().endsWith(".csv");
}

const IMPORT_FORM: MultipartUploadSpec<"unit"> = {
  fileField: "file",
  // "kg" or "lb", with room for the whitespace a client might add.
  textFields: { unit: 16 },
  maxParts: 2,
  maxFileBytes: MAX_IMPORT_FILE_BYTES,
  fileCapFor: ({ mimeType, filename }) =>
    isCsvUpload(mimeType, filename) ? MAX_IMPORT_FILE_BYTES : null,
};

export async function GET(request: Request): Promise<NextResponse> {
  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const query = readListQuery(new URL(request.url).searchParams);
  if (query === null) {
    return apiError(
      "bad_request",
      "That is not a list of imports this endpoint serves.",
    );
  }

  const outcome = await listWorkoutImports(auth.user.id, query);
  if (!outcome.ok) {
    return apiError("bad_request", "That page of imports cannot be continued.");
  }

  return NextResponse.json(outcome.page, { headers: { "Cache-Control": "no-store" } });
}

/**
 * The list's two parameters, each at most once. A repeated one is refused
 * rather than resolved by picking a copy: two cursors are two different pages,
 * and answering either would be a guess about which the client meant.
 */
function readListQuery(
  params: URLSearchParams,
): { filter: WorkoutImportFilter; cursor?: string } | null {
  const filters = params.getAll("filter");
  const cursors = params.getAll("cursor");
  if (filters.length !== 1 || cursors.length > 1) return null;

  const filter = workoutImportFilterSchema.safeParse(filters[0]);
  if (!filter.success) return null;

  const [cursor] = cursors;
  return cursor === undefined
    ? { filter: filter.data }
    : { filter: filter.data, cursor };
}

function fileNameOf(filename: string): string {
  return filename.trim() === "" ? "export.csv" : filename.trim().slice(0, 200);
}

export async function POST(request: Request): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "workout-import", MUTATION_RATE_LIMIT);
  if (limited) return limited;

  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const upload = await readMultipartUpload(request, IMPORT_FORM);
  if (!upload.ok) {
    return uploadRefusalResponse(upload, (reason) => {
      if (reason === "too_large" || reason === "unsupported_type") {
        return importRefusal(reason);
      }
      if (reason === "field_too_large") return unitRefusal();
      return undefined;
    });
  }

  const settings = await findProfileSnapshotSettings(auth.user.id);

  const unit = readUnit(upload.fields.unit, settings?.unitSystem);
  if (unit === null) return unitRefusal();

  // The same decoding `File.text()` applied: UTF-8, a leading BOM dropped,
  // malformed sequences replaced rather than thrown.
  const text = new TextDecoder().decode(upload.file.bytes);

  const outcome = await startWorkoutImport(auth.user.id, {
    fileName: fileNameOf(upload.file.filename),
    text,
    unit,
    timeZone: resolveTimeZone(settings?.timezone),
  });

  if (!outcome.ok) return importRefusal(outcome.reason);

  const run = await readWorkoutImport(auth.user.id, outcome.runId);
  if (run === null) return apiError("internal_error", "The import could not be read.");

  return NextResponse.json({ run }, { status: 201 });
}

/**
 * The unit the file is in: what the uploader said, else what their profile
 * works in. Null is a stated value that is not one of the two, which is a
 * malformed request rather than a default.
 */
function readUnit(
  value: string | undefined,
  unitSystem: "metric" | "imperial" | undefined,
): WorkoutImportUnit | null {
  if (value === undefined || value.trim() === "") {
    return entryUnitFor(unitSystem ?? "imperial");
  }

  const parsed = workoutImportUnitSchema.safeParse(value.trim());
  return parsed.success ? parsed.data : null;
}

function unitRefusal(): NextResponse {
  return apiError("bad_request", "That is not a unit this endpoint accepts.");
}
