import { NextResponse } from "next/server";
import { z } from "zod";

import {
  MAX_IMAGE_UPLOAD_BYTES,
  MAX_VIDEO_UPLOAD_BYTES,
} from "@/lib/inspiration/contract";
import { requireApiUser } from "@/server/auth/middleware";
import {
  readMultipartUpload,
  uploadRefusalResponse,
  type MultipartUploadSpec,
} from "@/server/http/multipart-upload";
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
 * The body is read as a stream (`readMultipartUpload`): the file's declared
 * type is checked against the whitelist the store writes extensions from, and
 * picks its cap, before a byte of the file is kept, and the bytes are counted
 * against that cap as they arrive — so an oversized upload costs a 413 at the
 * chunk that crosses, not the whole file. Only the four parts below may appear,
 * each at most once.
 */

export const dynamic = "force-dynamic";

const fieldsSchema = z.strictObject({
  inspirationId: z.uuid().nullable(),
  title: z.string().trim().min(1).max(200).nullable(),
  notes: z.string().trim().min(1).max(2000).nullable(),
});

/**
 * Each text part's cap in UTF-8 bytes, applied while it streams. Generous over
 * the schema's character limits (a UTF-16 unit is at most three UTF-8 bytes, so
 * 2000 characters of notes are at most 6000 bytes), so every value the schema
 * accepts fits, and the schema still has the last word.
 */
const FIELD_BYTES = { inspirationId: 64, title: 1024, notes: 8 * 1024 } as const;

const UPLOAD_FORM: MultipartUploadSpec<keyof typeof FIELD_BYTES> = {
  fileField: "file",
  textFields: FIELD_BYTES,
  maxParts: 4,
  maxFileBytes: Math.max(MAX_IMAGE_UPLOAD_BYTES, MAX_VIDEO_UPLOAD_BYTES),
  // The declared type, checked against the whitelist the store writes
  // extensions from: a type with nowhere to be written has nowhere to be
  // served from either.
  fileCapFor: ({ mimeType }) =>
    isInspirationMime(mimeType) ? uploadCapFor(mimeType) : null,
};

function textField(value: string | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed === "" ? null : trimmed;
}

export async function POST(request: Request): Promise<NextResponse> {
  const limited = enforceRateLimit(request, "inspiration-upload", MUTATION_RATE_LIMIT);
  if (limited) return limited;

  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const upload = await readMultipartUpload(request, UPLOAD_FORM);
  if (!upload.ok) {
    return uploadRefusalResponse(upload, (reason) => {
      if (reason === "too_large" || reason === "unsupported_type") {
        return inspirationRefusal(reason);
      }
      if (reason === "field_too_large") return fieldsRefusal();
      return undefined;
    });
  }

  const fields = fieldsSchema.safeParse({
    inspirationId: textField(upload.fields.inspirationId),
    title: textField(upload.fields.title),
    notes: textField(upload.fields.notes),
  });
  if (!fields.success) return fieldsRefusal();

  const { file } = upload;
  const outcome = await uploadInspirationMedia(auth.user.id, {
    inspirationId: fields.data.inspirationId,
    bytes: file.bytes,
    mime: file.mimeType,
    title: fields.data.title,
    notes: fields.data.notes,
  });

  if (!outcome.ok) return inspirationRefusal(outcome.reason);

  return NextResponse.json({ inspiration: outcome.inspiration }, { status: 201 });
}

function fieldsRefusal(): NextResponse {
  return apiError("bad_request", "The upload's fields are not what this accepts.");
}
