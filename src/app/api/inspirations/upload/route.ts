import { NextResponse } from "next/server";
import { z } from "zod";

import { requireApiUser } from "@/server/auth/middleware";
import { MUTATION_RATE_LIMIT } from "@/server/http/rate-limit";
import { apiError, enforceRateLimit } from "@/server/http/request";
import {
  isInspirationMime,
  uploadCapFor,
  uploadInspirationMedia,
} from "@/server/services/inspirations";

import { inspirationRefusal } from "../refusals";

/**
 * `POST /api/inspirations/upload` — the file itself, as multipart form data.
 *
 * Not JSON: a 60 MB clip base64-encoded is 80 MB of string, and the JSON body
 * helper caps a request at 64 KiB for good reason. The form carries `file` and,
 * optionally, the `inspirationId` of an entry a resolver already created plus a
 * `title` and `notes`.
 *
 * The type and the size are decided from the part's own metadata before a
 * single byte is read into memory, so an oversized upload costs a 413 rather
 * than the whole file.
 */

export const dynamic = "force-dynamic";

const fieldsSchema = z.strictObject({
  inspirationId: z.uuid().nullable(),
  title: z.string().trim().min(1).max(200).nullable(),
  notes: z.string().trim().min(1).max(2000).nullable(),
});

function textField(form: FormData, name: string): string | null {
  const value = form.get(name);
  if (typeof value !== "string") return null;

  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

export async function POST(request: Request): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "inspiration-upload", MUTATION_RATE_LIMIT);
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

  const fields = fieldsSchema.safeParse({
    inspirationId: textField(form, "inspirationId"),
    title: textField(form, "title"),
    notes: textField(form, "notes"),
  });

  if (!fields.success) {
    return apiError("bad_request", "The upload's fields are not what this accepts.");
  }

  // The browser's own type, checked against the whitelist the store writes
  // extensions from: a type with nowhere to be written has nowhere to be
  // served from either.
  if (!isInspirationMime(file.type)) return inspirationRefusal("unsupported_type");
  if (file.size > uploadCapFor(file.type)) return inspirationRefusal("too_large");

  const bytes = new Uint8Array(await file.arrayBuffer());

  const outcome = await uploadInspirationMedia(auth.user.id, {
    inspirationId: fields.data.inspirationId,
    bytes,
    mime: file.type,
    title: fields.data.title,
    notes: fields.data.notes,
  });

  if (!outcome.ok) return inspirationRefusal(outcome.reason);

  return NextResponse.json({ inspiration: outcome.inspiration }, { status: 201 });
}
