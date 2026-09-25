import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { join } from "node:path";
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
 * below. The service worker is told not to cache them at all (src/app/sw.ts),
 * but the worker is not the only cache: the browser's own HTTP cache sits under
 * it, belongs to the browser profile rather than the account, and answers a
 * fresh entry without asking this route. So a private answer is
 * `private, no-store` — nothing below the page may keep it — and the session
 * alone is not enough: the entry's owner has to be the person asking.
 *
 * The inbox asks for these with a `?v=` query (`PRIVATE_MEDIA_URL_VERSION` in
 * src/server/services/inspirations.ts). The route reads nothing from it and
 * does not require it: the query only moves an upgraded page's requests off the
 * cache keys an older answer was stored under, and a stored path, an old page
 * or a saved link without it must keep reaching the same check.
 */

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ path: string[] }> };

/**
 * The only two first segments this route serves, compared exactly.
 *
 * `storagePathFor` (src/server/imports/exercise-media/fetch.ts) writes dataset
 * animations under `exercises/`, and `writeInspirationMedia`
 * (src/server/media/store.ts) writes uploads under `inspirations/`; nothing
 * else writes to the volume. Every other first segment is refused.
 *
 * An allowlist because privacy is decided on this string while the file is
 * opened on a filesystem that may disagree about what the string names. A
 * case-insensitive volume — macOS, a Docker Desktop bind mount, an SMB-preset
 * TrueNAS dataset — opens `Inspirations/<id>/<file>` as the upload itself, and
 * some filesystems drop a trailing dot or space from a name. A rule that said
 * "private if it equals `inspirations`, public otherwise" served those
 * spellings as public, immutable and owner-unchecked. Refusing everything that
 * is not one of two exact names holds whatever the filesystem folds, because
 * no spelling reaches the disk without first being one of them. It is the same
 * rule, for the same reason, as `PUBLIC_MEDIA_PREFIX` in src/app/sw.ts.
 */
const PUBLIC_PREFIX = "exercises";
const PRIVATE_PREFIX = "inspirations";

/**
 * What every private answer and every refusal says about caching.
 *
 * `no-store` keeps the bytes out of the browser's HTTP cache, which the service
 * worker's own fetch goes through too, so a later account on the same browser
 * cannot be handed them without this route running. `no-store` alone already
 * forbids every cache; `private` adds nothing for a browser and says, to any
 * proxy in between, whose answer this is.
 */
const NO_STORE = "private, no-store";

/**
 * The one refusal this route gives, whatever was refused.
 *
 * A path outside the volume, a type it does not serve, a file that is not
 * there, someone else's entry: a caller probing the volume must learn nothing
 * from the difference, so they share status, body and headers. And none of them
 * may be stored — a kept 404 would go on answering after the file arrived, and
 * a refusal with a different cache header from its neighbours would be the
 * difference a probe looks for. Public paths get the same one for that reason.
 */
function notFound(): Response {
  return new Response("Not found", {
    status: 404,
    headers: { "Cache-Control": NO_STORE, "X-Content-Type-Options": "nosniff" },
  });
}

export async function GET(_request: Request, context: Context): Promise<Response> {
  const auth = await requireApiUser();
  if (!auth.ok) {
    // A fresh response per call, so setting a header on it touches nothing
    // shared. Nothing in a sign-in refusal is worth a browser keeping.
    auth.response.headers.set("Cache-Control", NO_STORE);
    return auth.response;
  }

  const { path } = await context.params;

  // Before anything is resolved or looked up: a name outside the allowlist is
  // the same refusal as a file that is not there. See `PUBLIC_PREFIX`.
  const area = path[0];
  if (area !== PUBLIC_PREFIX && area !== PRIVATE_PREFIX) return notFound();

  const resolved = resolveMediaPath(env.MEDIA_STORAGE_PATH, path);

  // One answer for every refusal, including a path that does not exist. A
  // caller probing the volume learns nothing from the difference between
  // "outside the root" and "not there".
  if (!resolved.ok) return notFound();

  const isPrivate = area === PRIVATE_PREFIX;

  if (isPrivate && !(await ownsInspiration(path[1], auth.user.id))) {
    // Same 404 as a missing file: someone else's entry id must not be
    // distinguishable from one that does not exist.
    return notFound();
  }

  // The name is inside the volume; this asks whether the file is, and inside
  // the part of it the check above was about. A symlink would pass the first
  // check and fail this one — including one that stays in the volume but
  // crosses over: from the public animations into someone's uploads, which
  // would serve them with no owner check at all, or from one entry into
  // another, which would serve someone else's upload under an entry the
  // caller does own. So the bound is the entry's own directory for a private
  // file and the public area for an animation, not the whole volume.
  const filePath = await realPathWithinRoot(
    isPrivate
      ? join(env.MEDIA_STORAGE_PATH, PRIVATE_PREFIX, path[1]!)
      : join(env.MEDIA_STORAGE_PATH, PUBLIC_PREFIX),
    resolved.absolutePath,
  );
  if (filePath === null) return notFound();

  let size: number;

  try {
    const info = await stat(filePath);
    if (!info.isFile()) return notFound();
    size = info.size;
  } catch {
    return notFound();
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
      // A private upload is kept by nothing. It used to get a day in the
      // browser's own cache, and a day is exactly how long the next account on
      // the same browser could be served it without the ownership check above
      // running at all: the HTTP cache answers a fresh entry by URL alone, for
      // the page and for the service worker's network fetch alike. See
      // `NO_STORE` above and docs/PWA.md "Exercise media".
      "Cache-Control": isPrivate ? NO_STORE : "public, max-age=31536000, immutable",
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
