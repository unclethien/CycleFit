import { z } from "zod";

import {
  inspirationDetailSchema,
  inspirationListItemSchema,
  type InspirationDetail,
  type InspirationListItem,
} from "@/lib/inspiration/contract";
import { accountFetch } from "@/lib/query/account-fetch";

/**
 * The client half of the inspiration inbox.
 *
 * Its own fetch rather than `fetchJson` for the same reason the coach has one:
 * the inbox's refusals are not interchangeable. "That link points inside the
 * network", "that file is too big", "an exercise with that name already
 * exists" and "that candidate was already decided" each ask something
 * different of the person, and the server says which in `reason`. A helper that
 * carried only the status would leave the screen guessing.
 *
 * Responses are parsed, not cast: a candidate status the client misreads is a
 * decided exercise rendered as one still waiting.
 *
 * Browser-safe — no server imports.
 */

export const INSPIRATION_FAILURES = [
  "not_http",
  "private_host",
  "unsupported_type",
  "too_large",
  "unreachable",
  "not_found",
  "slug_taken",
  "already_decided",
  "too_many_candidates",
  "unknown_taxonomy",
] as const;

export type InspirationFailure = (typeof INSPIRATION_FAILURES)[number];

const refusalSchema = z.object({
  reason: z.enum(INSPIRATION_FAILURES).nullish(),
  error: z.object({ message: z.string() }).nullish(),
});

/**
 * A refusal from an inbox endpoint.
 *
 * `reason` is null for the failures that are not the inbox's own — a rate
 * limit, an expired session, a proxy's 502 — which the screen shows as a plain
 * message rather than as advice about the link or the file.
 */
export class InspirationError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly reason: InspirationFailure | null,
  ) {
    super(message);
    this.name = "InspirationError";
  }
}

async function refusal(response: Response): Promise<InspirationError> {
  let message = `Request failed (${String(response.status)})`;
  let reason: InspirationFailure | null = null;

  try {
    const parsed = refusalSchema.safeParse(await response.json());
    if (parsed.success) {
      message = parsed.data.error?.message ?? message;
      reason = parsed.data.reason ?? null;
    }
  } catch {
    // A non-JSON body — a proxy's HTML error page — leaves only the status.
  }

  return new InspirationError(response.status, message, reason);
}

const listResponseSchema = z.object({
  inspirations: z.array(inspirationListItemSchema),
});
const itemResponseSchema = z.object({ inspiration: inspirationListItemSchema });
const detailResponseSchema = z.object({ inspiration: inspirationDetailSchema });
const drainResponseSchema = z.object({ processed: z.array(z.uuid()) });
const decisionResponseSchema = z.object({
  inspiration: inspirationDetailSchema,
  exerciseId: z.uuid().nullable(),
});

export type CandidateDecisionInput =
  | { outcome: "link"; exerciseId: string }
  | {
      outcome: "create_variant";
      baseExerciseId: string;
      relationship: string;
      modality: string;
      /** Required: without a pattern the planner can never offer the exercise. */
      movementPatternSlug: string;
      muscleSlugs: string[];
      equipmentSlugs: string[];
    }
  | {
      outcome: "create_new";
      modality: string;
      movementPatternSlug: string;
      muscleSlugs: string[];
      equipmentSlugs: string[];
    }
  | { outcome: "reject" };

export type NameCandidateBody = {
  name: string;
  repMin?: number | null;
  repMax?: number | null;
};

export type UploadInspirationBody = {
  file: File;
  /** The entry a resolver already created, when the upload answers its prompt. */
  inspirationId?: string;
  title?: string | null;
  notes?: string | null;
};

const inspirations = (path = "") => `/api/inspirations${path}`;

/**
 * Named on every JSON write, bodiless ones included. A proxy in front of the
 * server may frame a bodiless POST or DELETE as chunked, and a write that names
 * its type is judged on that, not on framing.
 */
const JSON_HEADERS = { "content-type": "application/json" };

async function request<T>(
  schema: z.ZodType<T>,
  url: string,
  init?: RequestInit,
): Promise<T> {
  const response = await accountFetch(url, init);
  if (!response.ok) throw await refusal(response);

  return schema.parse(await response.json());
}

async function sendJson<T>(
  schema: z.ZodType<T>,
  url: string,
  body: unknown,
  method = "POST",
): Promise<T> {
  return request(schema, url, {
    method,
    headers: JSON_HEADERS,
    body: JSON.stringify(body),
  });
}

export async function listInspirations(
  signal?: AbortSignal,
): Promise<InspirationListItem[]> {
  const { inspirations: entries } = await request(
    listResponseSchema,
    inspirations(),
    signal ? { signal } : {},
  );

  return entries;
}

export async function getInspiration(
  id: string,
  signal?: AbortSignal,
): Promise<InspirationDetail> {
  const { inspiration } = await request(
    detailResponseSchema,
    inspirations(`/${id}`),
    signal ? { signal } : {},
  );

  return inspiration;
}

/**
 * A link, with the title the person typed for it when there is one. A title
 * left blank is not sent, so the link's own title stands.
 */
export async function postInspirationUrl(
  url: string,
  title: string | null = null,
): Promise<InspirationListItem> {
  const { inspiration } = await sendJson(
    itemResponseSchema,
    inspirations(),
    title === null ? { url } : { url, title },
  );
  return inspiration;
}

/**
 * The file itself, as multipart form data.
 *
 * No `content-type` header: the browser sets it, and it has to carry the
 * boundary it generated for this body.
 */
export async function postInspirationUpload(
  body: UploadInspirationBody,
): Promise<InspirationListItem> {
  const form = new FormData();
  form.set("file", body.file);
  if (body.inspirationId !== undefined) form.set("inspirationId", body.inspirationId);
  if (body.title != null) form.set("title", body.title);
  if (body.notes != null) form.set("notes", body.notes);

  const { inspiration } = await request(itemResponseSchema, inspirations("/upload"), {
    method: "POST",
    body: form,
  });

  return inspiration;
}

/** Asks the server to analyse what is waiting; answers the ids it processed. */
export async function postDrain(): Promise<string[]> {
  const { processed } = await request(drainResponseSchema, inspirations("/drain"), {
    method: "POST",
    headers: JSON_HEADERS,
  });

  return processed;
}

export async function postCandidateName(
  inspirationId: string,
  body: NameCandidateBody,
): Promise<InspirationDetail> {
  const { inspiration } = await sendJson(
    detailResponseSchema,
    inspirations(`/${inspirationId}/candidates`),
    body,
  );

  return inspiration;
}

export async function postCandidateDecision(
  candidateId: string,
  decision: CandidateDecisionInput,
): Promise<{ inspiration: InspirationDetail; exerciseId: string | null }> {
  return sendJson(
    decisionResponseSchema,
    inspirations(`/candidates/${candidateId}/decision`),
    decision,
  );
}

export async function deleteInspiration(id: string): Promise<void> {
  const response = await accountFetch(inspirations(`/${id}`), {
    method: "DELETE",
    headers: JSON_HEADERS,
  });
  if (!response.ok) throw await refusal(response);
}
