import { z } from "zod";

import {
  workoutImportRunPageSchema,
  workoutImportRunSchema,
  WORKOUT_IMPORT_FAILURES,
  type AssistedWeightDecision,
  type DiscardWorkoutImportExpectation,
  type MappingDecision,
  type WorkoutImportFailure,
  type WorkoutImportFilter,
  type WorkoutImportRun,
  type WorkoutImportRunPage,
  type WorkoutImportUnit,
} from "@/lib/imports/contract";
import { accountFetch } from "@/lib/query/account-fetch";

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
 * It also owns the import screen's addresses, which both sides read: the
 * pages parse them from Next's `searchParams` on the server, and the screen
 * reads the same ones from the address bar. One reader means the server and
 * the client cannot disagree about which run an address names.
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
  const response = await accountFetch(url, init);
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

/**
 * The run, or null when there is no such run of this user's.
 *
 * A 404 is an answer here rather than a failure: a run discarded in another
 * tab, another person's run and an id that never existed all read as "not
 * here", and the screen has one state for that. Any other refusal still throws.
 */
export async function findWorkoutImport(
  runId: string,
  signal?: AbortSignal,
): Promise<WorkoutImportRun | null> {
  try {
    return await getWorkoutImport(runId, signal);
  } catch (error) {
    if (isImportNotFound(error)) return null;
    throw error;
  }
}

/** Whether a refusal means the run is not there — gone, foreign or never made. */
export function isImportNotFound(error: unknown): boolean {
  return error instanceof WorkoutImportError && error.status === 404;
}

/**
 * One page of the owner's runs: those still waiting on a name, or every one.
 *
 * `cursor` is the previous page's opaque `nextCursor`, passed back untouched.
 * The server refuses one it can no longer verify with a 400, which the caller
 * reads as "start from the first page again".
 */
export async function listWorkoutImportRuns(
  filter: WorkoutImportFilter,
  cursor: string | null,
  signal?: AbortSignal,
): Promise<WorkoutImportRunPage> {
  const query = new URLSearchParams({ filter });
  if (cursor !== null) query.set("cursor", cursor);

  return request(
    workoutImportRunPageSchema,
    imports(`/workouts?${query.toString()}`),
    signal ? { signal } : {},
  );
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

/** How a name's weight is read, for a name that resolved to an assisted exercise. */
export async function postWorkoutImportAssistedWeight(
  runId: string,
  decision: AssistedWeightDecision,
): Promise<WorkoutImportRun> {
  const { run } = await request(
    runResponseSchema,
    imports(`/${runId}/assisted-weight`),
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(decision),
    },
  );

  return run;
}

/**
 * Discards a run. `expected` is the workouts-and-sets pair the confirmation
 * showed; given, the server refuses with reason `"changed"` when it no longer
 * matches what the delete would remove, and deletes nothing.
 */
export async function deleteWorkoutImportRun(
  runId: string,
  expected?: DiscardWorkoutImportExpectation,
): Promise<void> {
  const response = await accountFetch(imports(`/${runId}`), {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(expected === undefined ? {} : { expected }),
  });
  if (!response.ok) throw await refusal(response);
}

/** The import screen, with no run selected: the upload and the lists. */
export const IMPORT_SCREEN_PATH = "/history/import";

/**
 * The longest file name a return context carries — the bound the mapping
 * decision itself puts on `sourceName`, so a context that reads is always one
 * the mapping endpoint would accept.
 */
export const MAX_RETURN_SOURCE_NAME_LENGTH = 200;

/** One query value as Next's `searchParams` or `URLSearchParams.getAll` hand it. */
export type SearchParamValue = string | readonly string[] | null | undefined;

function valuesOf(value: SearchParamValue): readonly string[] {
  if (value === undefined || value === null) return [];
  return typeof value === "string" ? [value] : value;
}

const uuidSchema = z.uuid();

/**
 * The single value of a parameter that must be a UUID, lower-cased, or null.
 *
 * Exactly one: two copies are two different answers, and picking either would
 * be a guess about which one the link meant.
 */
function readUuid(value: SearchParamValue): string | null {
  const values = valuesOf(value);
  if (values.length !== 1) return null;

  const parsed = uuidSchema.safeParse(values[0]);
  return parsed.success ? parsed.data.toLowerCase() : null;
}

/**
 * Which run `?run=` selects: none, one, or something that is not a run id.
 *
 * `unreadable` is its own answer rather than "none" so that a mangled link
 * shows the same "that import is not here" as a foreign or deleted run,
 * instead of quietly showing the list as if nothing had been asked for.
 */
export type ImportRunSelection =
  { kind: "none" } | { kind: "run"; runId: string } | { kind: "unreadable" };

export function readImportRunSelection(value: SearchParamValue): ImportRunSelection {
  if (valuesOf(value).length === 0) return { kind: "none" };

  const runId = readUuid(value);
  return runId === null ? { kind: "unreadable" } : { kind: "run", runId };
}

/** The durable address of one run. */
export function importRunHref(runId: string): string {
  return `${IMPORT_SCREEN_PATH}?${new URLSearchParams({ run: runId }).toString()}`;
}

/**
 * The way back to a run from the custom-exercise form: which run, and which
 * of its names the exercise is being made for.
 *
 * Typed fields, not a return URL. Every address built from it is assembled
 * here from a UUID and a bounded name, so no link can point the form's way
 * out anywhere but this app's own import screen.
 */
export type ImportReturnContext = { runId: string; sourceName: string };

/**
 * A return context, or null unless there is exactly one run id that is a UUID
 * and exactly one non-blank name within the mapping's bound.
 *
 * The name is kept as written — it is compared with the file's own spelling
 * to find the row it belongs to — and it is only ever rendered as text.
 * Whether the run is the reader's is the page's check, not this one's.
 */
export function readImportReturnContext(
  run: SearchParamValue,
  sourceName: SearchParamValue,
): ImportReturnContext | null {
  const runId = readUuid(run);
  if (runId === null) return null;

  const names = valuesOf(sourceName);
  if (names.length !== 1) return null;

  const [name] = names;
  if (
    name === undefined ||
    name.trim() === "" ||
    name.length > MAX_RETURN_SOURCE_NAME_LENGTH
  ) {
    return null;
  }

  return { runId, sourceName: name };
}

/** The id of the exercise the form just created, or null. */
export function readImportExerciseId(value: SearchParamValue): string | null {
  return readUuid(value);
}

/** The custom-exercise form, opened for one waiting name of one run. */
export function customExerciseHref(context: ImportReturnContext): string {
  const query = new URLSearchParams({
    importRun: context.runId,
    sourceName: context.sourceName.slice(0, MAX_RETURN_SOURCE_NAME_LENGTH),
  });
  return `/library/new?${query.toString()}`;
}

/**
 * Back to the run from the form. With a created exercise it also says which
 * exercise and for which name, so the screen can offer it on that name's row;
 * without one it is the run's own address.
 */
export function importReturnHref(
  context: ImportReturnContext,
  createdExerciseId?: string,
): string {
  if (createdExerciseId === undefined) return importRunHref(context.runId);

  const query = new URLSearchParams({
    run: context.runId,
    sourceName: context.sourceName,
    created: createdExerciseId,
  });
  return `${IMPORT_SCREEN_PATH}?${query.toString()}`;
}
