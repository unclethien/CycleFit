import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable } from "node:stream";

import { z } from "zod";

import { requireApiUser } from "@/server/auth/middleware";
import { env } from "@/server/env";
import { realPathWithinRoot, resolveMediaPath } from "@/server/media/serve";
import { findInspirationOwner } from "@/server/repositories/inspirations";

/**
 * `GET /media/<path>` — files from the media volume.
 *
 * Outside `/api/` on purpose. docs/PWA.md states flatly that API responses are
 * never cached, and these are the opposite case: bytes that should be cached
 * hard, once per device. Putting them under `/api/` would either break that
 * rule or make it a rule with an exception, and a caching rule with an
 * exception is a caching rule nobody can reason about.
 *
 * Two kinds of file live here and they are not cached the same way.
 *
 * Dataset animations are the same bytes for everyone and their names carry the
 * dataset commit, so they are `public, immutable` and the service worker may
 * serve them without asking the network.
 *
 * Everything under `inspirations/` is one person's own upload. docs/PWA.md
 * calls that out directly: cache-first stops being acceptable the moment
 * private per-user media is served, because a cache hit skips the session check
 * below. So these answer `private, max-age=86400`, the worker is told not to
 * cache them at all (src/app/sw.ts), and the session alone is not enough —
 * the entry's owner has to be the person asking.
 */

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ path: string[] }> };

/** The prefix `writeInspirationMedia` stores private uploads under. */
const PRIVATE_PREFIX = "inspirations";

export async function GET(_request: Request, context: Context): Promise<Response> {
  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const { path } = await context.params;
  const resolved = resolveMediaPath(env.MEDIA_STORAGE_PATH, path);

  // One answer for every refusal, including a path that does not exist. A
  // caller probing the volume learns nothing from the difference between
  // "outside the root" and "not there".
  if (!resolved.ok) return new Response("Not found", { status: 404 });

  const isPrivate = path[0] === PRIVATE_PREFIX;

  if (isPrivate && !(await ownsInspiration(path[1], auth.user.id))) {
    // Same 404 as a missing file: someone else's entry id must not be
    // distinguishable from one that does not exist.
    return new Response("Not found", { status: 404 });
  }

  // The name is inside the volume; this asks whether the file is. A symlink
  // would pass the first check and fail this one.
  const filePath = await realPathWithinRoot(
    env.MEDIA_STORAGE_PATH,
    resolved.absolutePath,
  );
  if (filePath === null) return new Response("Not found", { status: 404 });

  let size: number;

  try {
    const info = await stat(filePath);
    if (!info.isFile()) return new Response("Not found", { status: 404 });
    size = info.size;
  } catch {
    return new Response("Not found", { status: 404 });
  }

  // Streamed rather than read into memory: an animation is around 120 KB but
  // the same route serves whatever else lands in the volume.
  const stream = Readable.toWeb(
    createReadStream(filePath),
  ) as ReadableStream<Uint8Array>;

  return new Response(stream, {
    headers: {
      "Content-Type": resolved.contentType,
      "Content-Length": String(size),
      // Public media is safe to cache forever because the name is not reused:
      // exercise media file names carry the dataset commit, so a re-fetch at a
      // new commit writes a new name rather than changing these bytes. Note
      // what that costs — the service worker serves a hit without asking the
      // network, so the session check above does not run again for a file this
      // browser has already seen (docs/PWA.md "Exercise media"). Fine for
      // dataset animations, which are the same bytes for everyone.
      //
      // A private upload gets a day in the browser's own cache and nothing in
      // any shared one, which is the longest a per-user file can be held while
      // the ownership check above still means something.
      "Cache-Control": isPrivate
        ? "private, max-age=86400"
        : "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

/**
 * Whether this person owns the entry a private path belongs to.
 *
 * The id is checked for shape before it reaches the database: the segment came
 * out of a URL, and handing a non-uuid to a uuid column raises a driver error
 * that would answer 500 to what is plainly a 404.
 */
async function ownsInspiration(
  inspirationId: string | undefined,
  userId: string,
): Promise<boolean> {
  if (inspirationId === undefined) return false;
  if (!z.uuid().safeParse(inspirationId).success) return false;

  return (await findInspirationOwner(inspirationId)) === userId;
}
