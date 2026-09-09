import { NextResponse } from "next/server";

import {
  MAX_IMPORT_FILE_BYTES,
  workoutImportUnitSchema,
  type WorkoutImportUnit,
} from "@/lib/imports/contract";
import { entryUnitFor } from "@/lib/workouts/load-units";
import { requireApiUser } from "@/server/auth/middleware";
import { MUTATION_RATE_LIMIT } from "@/server/http/rate-limit";
import { apiError, enforceRateLimit } from "@/server/http/request";
import { findProfileSnapshotSettings } from "@/server/repositories/profile";
import {
  readWorkoutImport,
  startWorkoutImport,
} from "@/server/services/workout-import";
import { resolveTimeZone } from "@/server/time/zone";

import { importRefusal } from "../refusals";

/**
 * `POST /api/imports/workouts` — the export file, as multipart form data.
 *
 * Not JSON: the body helper caps a request at 64 KiB, and a five-megabyte CSV
 * is what this endpoint exists for. The form carries `file` and an optional
 * `unit` saying which unit the file's numbers are in — an export with no unit
 * column does not say, and reading pounds as kilograms would double every load
 * in the person's history.
 *
 * The size is decided from the part's own metadata before a byte is read, so an
 * oversized upload costs a 413 rather than the whole file. The zone is the
 * user's own profile zone rather than anything the client sends: the file's
 * times are local wall-clock, and which day they land on decides which cycle,
 * which week and which streak they belong to.
 */

export const dynamic = "force-dynamic";

/** What a browser sends for a `.csv`, across platforms. */
const CSV_TYPES: ReadonlySet<string> = new Set([
  "text/csv",
  "application/csv",
  "text/comma-separated-values",
  "application/vnd.ms-excel",
  "text/plain",
  "",
]);

function isCsvUpload(file: File | Blob): boolean {
  const type = file.type.split(";")[0]?.trim().toLowerCase() ?? "";
  if (CSV_TYPES.has(type)) return true;

  // A name is the fallback, not the rule: Android and some desktop browsers
  // report `application/octet-stream` for a file they have no handler for.
  return "name" in file && typeof file.name === "string"
    ? file.name.toLowerCase().endsWith(".csv")
    : false;
}

function fileNameOf(file: File | Blob): string {
  const name = "name" in file && typeof file.name === "string" ? file.name : "";
  return name.trim() === "" ? "export.csv" : name.trim().slice(0, 200);
}

export async function POST(request: Request): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "workout-import", MUTATION_RATE_LIMIT);
  if (limited) return limited;

  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return apiError("bad_request", "That request is not a file upload.");
  }

  const file = form.get("file");
  if (!(file instanceof Blob)) {
    return apiError("bad_request", "The upload is missing its file.");
  }

  if (!isCsvUpload(file)) return importRefusal("unsupported_type");
  if (file.size > MAX_IMPORT_FILE_BYTES) return importRefusal("too_large");

  const settings = await findProfileSnapshotSettings(auth.user.id);

  const unit = readUnit(form.get("unit"), settings?.unitSystem);
  if (unit === null) {
    return apiError("bad_request", "That is not a unit this endpoint accepts.");
  }

  const text = await file.text();

  const outcome = await startWorkoutImport(auth.user.id, {
    fileName: fileNameOf(file),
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
  value: FormDataEntryValue | null,
  unitSystem: "metric" | "imperial" | undefined,
): WorkoutImportUnit | null {
  if (typeof value !== "string" || value.trim() === "") {
    return entryUnitFor(unitSystem ?? "imperial");
  }

  const parsed = workoutImportUnitSchema.safeParse(value.trim());
  return parsed.success ? parsed.data : null;
}
