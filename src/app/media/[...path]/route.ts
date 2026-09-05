import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable } from "node:stream";

import { requireApiUser } from "@/server/auth/middleware";
import { env } from "@/server/env";
import { realPathWithinRoot, resolveMediaPath } from "@/server/media/serve";

/**
 * `GET /media/<path>` — files from the media volume.
 *
 * Outside `/api/` on purpose. docs/PWA.md states flatly that API responses are
 * never cached, and these are the opposite case: immutable bytes that should be
 * cached hard, once per device. Putting them under `/api/` would either break
 * that rule or make it a rule with an exception, and a caching rule with an
 * exception is a caching rule nobody can reason about.
 *
 * Signed in only. The volume holds a person's own uploads next to the exercise
 * animations, and there is no per-file ACL to lean on, so the session is the
 * whole of the authorization.
 */

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ path: string[] }> };

export async function GET(_request: Request, context: Context): Promise<Response> {
  const auth = await requireApiUser();
  if (!auth.ok) return auth.response;

  const { path } = await context.params;
  const resolved = resolveMediaPath(env.MEDIA_STORAGE_PATH, path);

  // One answer for every refusal, including a path that does not exist. A
  // caller probing the volume learns nothing from the difference between
  // "outside the root" and "not there".
  if (!resolved.ok) return new Response("Not found", { status: 404 });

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
      // Safe to cache forever because the name is not reused: exercise media
      // file names carry the dataset commit, so a re-fetch at a new commit
      // writes a new name rather than changing these bytes. Note what this
      // costs: the service worker serves a hit without asking the network, so
      // the session check above does not run again for a file this browser has
      // already seen (docs/PWA.md "Exercise media"). Fine for dataset
      // animations, which are the same bytes for everyone; private per-user
      // media would need its own route prefix and its own strategy.
      "Cache-Control": "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
