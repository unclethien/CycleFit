import { realpath } from "node:fs/promises";
import { isAbsolute, join, resolve, sep } from "node:path";

/**
 * Turning a URL path into a file path under the media volume.
 *
 * The media volume holds exercise animations (docs/DATA_SOURCES.md) alongside
 * whatever else the app writes there, and this is the only code that maps
 * untrusted path segments onto it. So it is written as a whitelist, not a
 * blacklist: a segment has to look like a file name and the resolved path has
 * to land inside the root, or the request is refused.
 *
 * `resolveMediaPath` is pure, which is what lets the confinement rules be
 * tested exhaustively without a volume to test against. It cannot be the whole
 * answer, though: a name that is lexically inside the root can still be a
 * symlink pointing out of it, and only the filesystem knows. `realPathWithinRoot`
 * is that second check, and the route runs both.
 */

/** What the browser is told a file is, keyed by extension. */
const CONTENT_TYPES: Record<string, string> = {
  ".gif": "image/gif",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".mp4": "video/mp4",
  // Phone cameras hand back QuickTime and browsers record WebM, so the
  // inspiration inbox writes both alongside the dataset's mp4 animations.
  ".mov": "video/quicktime",
  ".webm": "video/webm",
};

/**
 * The content type for a path, or null when the extension is not one we serve.
 *
 * Null is a refusal, not a fallback: sniffing or defaulting to
 * `application/octet-stream` would let anything that reached the volume be
 * handed to a browser, and the volume is written to by uploads.
 */
export function contentTypeFor(path: string): string | null {
  const dot = path.lastIndexOf(".");
  return dot === -1 ? null : (CONTENT_TYPES[path.slice(dot).toLowerCase()] ?? null);
}

export type MediaResolution =
  | { ok: true; absolutePath: string; contentType: string }
  | {
      ok: false;
      reason: "empty" | "bad_segment" | "escapes_root" | "unsupported_type";
    };

/**
 * The same question about a directory, which has no extension to serve.
 *
 * Writers need it: the inspiration store creates and deletes a per-entry
 * directory, and `rm -r` on a path assembled from an id is exactly the call
 * that must not be trusted to `join` alone.
 */
export type MediaDirectoryResolution =
  | { ok: true; absolutePath: string }
  | { ok: false; reason: "empty" | "bad_segment" | "escapes_root" };

/** Anything that is not plainly a file or directory name inside the volume. */
function segmentIsSafe(segment: string): boolean {
  if (segment.length === 0) return false;
  if (segment === "." || segment === "..") return false;
  if (isAbsolute(segment)) return false;

  // Separators, drive letters and NUL are all ways of leaving the segment.
  // Next has already percent-decoded these, so this sees what the filesystem
  // would see rather than what the URL looked like.
  return !/[\\/\0]/.test(segment) && !/^[A-Za-z]:/.test(segment);
}

/**
 * Resolve `/media/<...segments>` to a real path inside `root`, refusing any
 * extension the app does not serve.
 */
export function resolveMediaPath(root: string, segments: string[]): MediaResolution {
  const directory = resolveMediaDirectory(root, segments);
  if (!directory.ok) return directory;

  const contentType = contentTypeFor(directory.absolutePath);
  if (contentType === null) return { ok: false, reason: "unsupported_type" };

  return { ok: true, absolutePath: directory.absolutePath, contentType };
}

/**
 * The segment and containment half of the rules, without the extension check —
 * the part that applies to any name under the volume, file or not.
 *
 * The root containment check is kept even though every segment is already
 * validated: the two together mean a future relaxation of the segment rules
 * cannot silently become a path traversal, and a symlinked or oddly-cased root
 * still has to agree.
 */
export function resolveMediaDirectory(
  root: string,
  segments: string[],
): MediaDirectoryResolution {
  if (segments.length === 0) return { ok: false, reason: "empty" };
  if (!segments.every(segmentIsSafe)) return { ok: false, reason: "bad_segment" };

  const base = resolve(root);
  const absolutePath = resolve(join(base, ...segments));

  if (absolutePath !== base && !absolutePath.startsWith(base + sep)) {
    return { ok: false, reason: "escapes_root" };
  }

  return { ok: true, absolutePath };
}

/**
 * The same containment question, asked of the filesystem: the real path, or
 * null when it leaves the volume or cannot be read at all.
 *
 * `resolveMediaPath` compares strings, and a string can lie. A symlink written
 * into the volume — by a future upload feature, by an operator restoring a
 * backup, by an extracted archive — is lexically inside the root and points
 * wherever it likes, and `createReadStream` would follow it and serve the
 * target. Nothing in this codebase writes one today; this is here so that
 * staying true is not a condition of the confinement holding.
 *
 * A missing file lands in the same `null` as an escape, which is all the route
 * needs: both are one 404.
 */
export async function realPathWithinRoot(
  root: string,
  absolutePath: string,
): Promise<string | null> {
  try {
    // The root itself is resolved too: a volume mounted through a symlink (a
    // `/data` that is really `/mnt/tank/data`) would otherwise fail every
    // request, since the real file path would never start with the given root.
    const base = await realpath(resolve(root));
    const real = await realpath(absolutePath);

    return real === base || real.startsWith(base + sep) ? real : null;
  } catch {
    return null;
  }
}
