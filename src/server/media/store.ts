import { createHash } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";

import { INSPIRATION_MIME_TYPES } from "@/lib/inspiration/contract";
import { resolveMediaDirectory, resolveMediaPath } from "@/server/media/serve";

/**
 * Writing inspiration media to the media volume.
 *
 * The volume is the only place these bytes live (DATA_MODEL.md keeps media out
 * of Postgres), and this is the only code that puts them there, so the two
 * things that could go wrong are both handled here rather than at the call
 * site: a name assembled from an id that is not really an id, and a reader
 * seeing a half-written file.
 *
 * The name is the content hash, which makes the write idempotent — the same
 * bytes land on the same path, so a retried upload overwrites itself instead of
 * leaving an orphan. The path is then re-checked through the same confinement
 * rules the serving route applies, because a value that reaches `join` from a
 * caller is not an id until something has said so.
 *
 * `<name>.tmp` then `rename` because `rename` within one filesystem is atomic:
 * the serving route either finds nothing or finds the whole file, never the
 * first 40 KB of a video.
 */

/** The directory every entry's media lives under, relative to the root. */
const MEDIA_PREFIX = "inspirations";

/** Enough of the digest to make collisions irrelevant at inbox scale. */
const NAME_HASH_LENGTH = 16;

/**
 * A mime the inbox does not accept, or an id that is not a usable path
 * segment. Both are refusals of a caller's argument rather than I/O failures,
 * which is why they are one error type and not a result union: the ingestion
 * service validates the mime against the same map before it ever gets here, so
 * reaching this is a bug, not a user mistake.
 */
export class MediaStoreError extends Error {
  readonly reason: "unsupported_type" | "bad_path";

  constructor(reason: "unsupported_type" | "bad_path", message: string) {
    super(message);
    this.name = "MediaStoreError";
    this.reason = reason;
  }
}

export type WriteInspirationMediaInput = {
  /** `MEDIA_STORAGE_PATH`. Files land under `<root>/inspirations/<id>/`. */
  root: string;
  inspirationId: string;
  bytes: Uint8Array;
  /** Must be a key of `INSPIRATION_MIME_TYPES`; the extension comes from it. */
  mime: string;
};

export type StoredInspirationMedia = {
  /** Relative to the root, and the tail of the `/media/...` URL. */
  storagePath: string;
  sizeBytes: number;
  /** Full digest; the file name carries only its first 16 characters. */
  sha256: string;
};

/** The mime map widened to a lookup, so an unknown key is `undefined`. */
const EXTENSIONS: Record<string, string> = INSPIRATION_MIME_TYPES;

function extensionFor(mime: string): string {
  const extension = EXTENSIONS[mime];

  if (extension === undefined) {
    throw new MediaStoreError("unsupported_type", `Unsupported media type: ${mime}`);
  }

  return extension;
}

export async function writeInspirationMedia({
  root,
  inspirationId,
  bytes,
  mime,
}: WriteInspirationMediaInput): Promise<StoredInspirationMedia> {
  const extension = extensionFor(mime);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const fileName = `${sha256.slice(0, NAME_HASH_LENGTH)}.${extension}`;
  const segments = [MEDIA_PREFIX, inspirationId, fileName];

  const directory = resolveMediaDirectory(root, [MEDIA_PREFIX, inspirationId]);
  if (!directory.ok) {
    throw new MediaStoreError(
      "bad_path",
      `Refusing to write outside the media root (${directory.reason}).`,
    );
  }

  // The file path is resolved separately rather than joined onto the directory:
  // the extension check is part of the confinement rules, and a mime map entry
  // that produced a name the route could not serve would otherwise write bytes
  // nothing can ever read.
  const file = resolveMediaPath(root, segments);
  if (!file.ok) {
    throw new MediaStoreError(
      "bad_path",
      `Refusing to write outside the media root (${file.reason}).`,
    );
  }

  await mkdir(directory.absolutePath, { recursive: true });

  const temporaryPath = `${file.absolutePath}.tmp`;
  await writeFile(temporaryPath, bytes);

  try {
    await rename(temporaryPath, file.absolutePath);
  } catch (error) {
    // A failed rename would otherwise leave the partial file behind for every
    // retry to trip over.
    await rm(temporaryPath, { force: true });
    throw error;
  }

  return {
    // Forward slashes rather than the platform separator: this string is stored
    // in `inspiration_media.storage_path` and handed to the browser as the tail
    // of a `/media/` URL.
    storagePath: segments.join("/"),
    sizeBytes: bytes.byteLength,
    sha256,
  };
}

/**
 * Remove everything stored for one entry.
 *
 * The whole directory, because an entry has exactly one media row and a
 * re-upload of different bytes leaves the previous name behind — deleting the
 * row's path alone would keep the volume growing with files nothing points at.
 * `force` so deleting an entry that never got a file is not an error.
 */
export async function removeInspirationMedia({
  root,
  inspirationId,
}: {
  root: string;
  inspirationId: string;
}): Promise<void> {
  const directory = resolveMediaDirectory(root, [MEDIA_PREFIX, inspirationId]);
  if (!directory.ok) {
    throw new MediaStoreError(
      "bad_path",
      `Refusing to delete outside the media root (${directory.reason}).`,
    );
  }

  await rm(directory.absolutePath, { recursive: true, force: true });
}
