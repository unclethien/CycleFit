import { z } from "zod";

import {
  workoutImportRunSchema,
  WORKOUT_IMPORT_FAILURES,
  type MappingDecision,
  type WorkoutImportFailure,
  type WorkoutImportRun,
  type WorkoutImportUnit,
} from "@/lib/imports/contract";

/**
 * The client half of the workout importer.
 *
 * Its own fetch rather than `fetchJson`, for the reason the inspiration inbox
 * has one: the refusals are not interchangeable. "That is not an export this
 * app reads", "you have already imported that file" and "that file is too
 * large" each ask something different of the person, and the server says which
 * in `reason`. A helper carrying only the status would leave the screen
 * guessing.
 *
 * Responses are parsed, not cast: a count the client misreads is a summary
 * claiming rows the import never saw.
 *
 * Browser-safe — no server imports.
 */

const refusalSchema = z.object({
  reason: z.enum(WORKOUT_IMPORT_FAILURES).nullish(),
  error: z.object({ message: z.string() }).nullish(),
});

/**
 * A refusal from an import endpoint.
 *
 * `reason` is null for the failures that are not the importer's own — a rate
 * limit, an expired session, a proxy's 502 — which the screen shows as a plain
 * message rather than as advice about the file.
 */
export class WorkoutImportError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly reason: WorkoutImportFailure | null,
  ) {
    super(message);
    this.name = "WorkoutImportError";
  }
}

async function refusal(response: Response): Promise<WorkoutImportError> {
  let message = `Request failed (${String(response.status)})`;
  let reason: WorkoutImportFailure | null = null;

  try {
    const parsed = refusalSchema.safeParse(await response.json());
    if (parsed.success) {
      message = parsed.data.error?.message ?? message;
      reason = parsed.data.reason ?? null;
    }
  } catch {
    // A non-JSON body — a proxy's HTML error page — leaves only the status.
  }

  return new WorkoutImportError(response.status, message, reason);
}

const runResponseSchema = z.object({ run: workoutImportRunSchema });

const imports = (path = "") => `/api/imports${path}`;

async function request<T>(
  schema: z.ZodType<T>,
  url: string,
  init?: RequestInit,
): Promise<T> {
  const response = await fetch(url, init);
  if (!response.ok) throw await refusal(response);

  return schema.parse(await response.json());
}

export type UploadWorkoutImportBody = {
  file: File;
  unit: WorkoutImportUnit;
};

/**
 * The file itself, as multipart form data.
 *
 * No `content-type` header: the browser sets it, and it has to carry the
 * boundary it generated for this body.
 */
export async function postWorkoutImport(
  body: UploadWorkoutImportBody,
): Promise<WorkoutImportRun> {
  const form = new FormData();
  form.set("file", body.file);
  form.set("unit", body.unit);

  const { run } = await request(runResponseSchema, imports("/workouts"), {
    method: "POST",
    body: form,
  });

  return run;
}

export async function getWorkoutImport(
  runId: string,
  signal?: AbortSignal,
): Promise<WorkoutImportRun> {
  const { run } = await request(
    runResponseSchema,
    imports(`/${runId}`),
    signal ? { signal } : {},
  );

  return run;
}

export async function postWorkoutImportMapping(
  runId: string,
  decision: MappingDecision,
): Promise<WorkoutImportRun> {
  const { run } = await request(runResponseSchema, imports(`/${runId}/mappings`), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(decision),
  });

  return run;
}

export async function deleteWorkoutImportRun(runId: string): Promise<void> {
  const response = await fetch(imports(`/${runId}`), { method: "DELETE" });
  if (!response.ok) throw await refusal(response);
}
