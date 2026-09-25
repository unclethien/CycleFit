import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { inArray } from "drizzle-orm";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { db, pool } from "@/server/db/client";
import type * as EnvModule from "@/server/env";
import type * as InspirationRepository from "@/server/repositories/inspirations";
import { inspirations, users } from "@/server/db/schema";
import { apiError } from "@/server/http/request";
import { attachMedia, createInspiration } from "@/server/repositories/inspirations";
import { getInspirationDetail } from "@/server/services/inspirations";

/**
 * `GET /media/<path>` at the HTTP boundary, against real Postgres and a real
 * media volume on disk.
 *
 * What is worth proving is what the browser is told to keep. The browser's own
 * HTTP cache sits below the service worker and belongs to the profile, not to
 * the account, so whatever a private answer lets it store can be handed to the
 * next person who signs in on the same browser without the server being
 * asked. Every answer to a private path — the owner's bytes and every refusal
 * alike — must therefore forbid storing, and the refusals must stay one answer:
 * someone else's entry and an entry that does not exist cannot be told apart
 * by status, body or header.
 *
 * Only the session guard is mocked, and the media root: the route reads it from
 * the validated env, which is pointed at a directory this file throws away.
 */

const volume = vi.hoisted(() => ({ root: "" }));

vi.mock("@/server/env", async (importOriginal) => {
  const actual = await importOriginal<typeof EnvModule>();
  return {
    ...actual,
    env: {
      ...actual.env,
      get MEDIA_STORAGE_PATH() {
        return volume.root;
      },
    },
  };
});

/**
 * The owner lookup, still real, but counted: a first segment the route does not
 * serve must be refused before anyone's ownership is asked about.
 */
const ownerLookups = vi.hoisted(() => ({ count: 0 }));

vi.mock("@/server/repositories/inspirations", async (importOriginal) => {
  const actual = await importOriginal<typeof InspirationRepository>();
  return {
    ...actual,
    findInspirationOwner: (id: string) => {
      ownerLookups.count += 1;
      return actual.findInspirationOwner(id);
    },
  };
});

let signedIn: { id: string; displayName: string; isAdmin: boolean } | null = null;

vi.mock("@/server/auth/middleware", () => ({
  requireApiUser: () =>
    Promise.resolve(
      signedIn === null
        ? { ok: false, response: apiError("unauthorized", "Sign in required.") }
        : { ok: true, user: signedIn },
    ),
}));

const { GET } = await import("@/app/media/[...path]/route");

/** A 1×1 PNG; the route never looks inside, but the bytes are checked back. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
  "base64",
);
const GIF = Buffer.from("R0lGODlhAQABAAAAACw=", "base64");

const PRIVATE_NO_STORE = "private, no-store";
const PUBLIC_IMMUTABLE = "public, max-age=31536000, immutable";

const OWNER = { id: uuidv7(), displayName: "Media Owner", isAdmin: false };
const STRANGER = { id: uuidv7(), displayName: "Someone Else", isAdmin: false };

/** The owner's entry, its stored file name, and a public animation. */
let entryId: string;
/** The stranger's own entry, holding a link into the owner's. */
let strangersEntryId: string;
/** A directory outside the volume, which the links below point into. */
let outside = "";
const DIRECTORY_PNG = "a-directory.png";
const DIRECTORY_GIF = "a-directory.gif";
const LINK_PNG = "a-link.png";
const LINK_GIF = "a-link.gif";
/** Links that stay inside the volume but cross from one checked area to another. */
const CROSSING_PNG = "a-crossing.png";

/**
 * First segments that are neither of the two the route serves: case variants,
 * a trailing dot (which some filesystems drop from a name) and trailing
 * whitespace. The private ones sit in front of the owner's entry, the public
 * ones in front of the animation.
 */
const PRIVATE_VARIANTS = [
  "Inspirations",
  "INSPIRATIONS",
  "inspirations.",
  "inspirations ",
];
const PUBLIC_VARIANTS = ["Exercises", "EXERCISES", "exercises."];

/** The volume path and URL a variant first segment names. */
function variant(area: string): { segments: string[]; url: string } {
  const segments = PRIVATE_VARIANTS.includes(area)
    ? [area, entryId, FILE]
    : [area, ...EXERCISE_PATH.slice(1)];
  return { segments, url: `/media/${segments.map(encodeURIComponent).join("/")}` };
}
const FILE = "0123456789abcdef.png";
const EXERCISE_PATH = [
  "exercises",
  "0b7c2f5e-1c9a-4d2e-9f00-3a1b2c3d4e5f",
  "c42ba6b-bench.gif",
];

/** Asks the route for `url`, deriving the path segments the way Next does. */
async function get(url: string): Promise<Response> {
  const parsed = new URL(url, "http://localhost");
  const path = parsed.pathname
    .replace(/^\/media\//, "")
    .split("/")
    .map((segment) => decodeURIComponent(segment));

  return GET(new Request(parsed), { params: Promise.resolve({ path }) });
}

/** Everything a caller could compare two answers by. */
async function observable(response: Response) {
  return {
    status: response.status,
    // The exact bytes, base64 so a failing diff stays readable: a refusal
    // must be byte-identical, and decoded text would only approximate a leak.
    body: Buffer.from(await response.arrayBuffer()).toString("base64"),
    headers: [...response.headers.entries()].sort(([a], [b]) => a.localeCompare(b)),
  };
}

beforeAll(async () => {
  volume.root = await mkdtemp(join(tmpdir(), "cyclefit-media-route-"));

  await db.insert(users).values([
    { id: OWNER.id, username: "media-route-owner", displayName: OWNER.displayName },
    {
      id: STRANGER.id,
      username: "media-route-other",
      displayName: STRANGER.displayName,
    },
  ]);

  entryId = await createInspiration(db, { userId: OWNER.id });
  const storagePath = `inspirations/${entryId}/${FILE}`;
  await attachMedia(db, {
    inspirationId: entryId,
    kind: "image",
    storagePath,
    mime: "image/png",
    sizeBytes: PNG.byteLength,
    source: "upload",
  });

  await mkdir(join(volume.root, "inspirations", entryId), { recursive: true });
  await writeFile(join(volume.root, storagePath), PNG);

  await mkdir(join(volume.root, ...EXERCISE_PATH.slice(0, -1)), { recursive: true });
  await writeFile(join(volume.root, ...EXERCISE_PATH), GIF);

  // Names the route must refuse although something is there: a directory
  // spelled like a file, and links out of the volume to a file that exists.
  await mkdir(join(volume.root, "inspirations", entryId, DIRECTORY_PNG));
  await mkdir(join(volume.root, ...EXERCISE_PATH.slice(0, -1), DIRECTORY_GIF));
  outside = await mkdtemp(join(tmpdir(), "cyclefit-media-outside-"));
  await writeFile(join(outside, "secret.png"), PNG);
  await writeFile(join(outside, "secret.gif"), GIF);
  await symlink(
    join(outside, "secret.png"),
    join(volume.root, "inspirations", entryId, LINK_PNG),
  );
  await symlink(
    join(outside, "secret.gif"),
    join(volume.root, ...EXERCISE_PATH.slice(0, -1), LINK_GIF),
  );

  // Links that never leave the volume: from the public animations into the
  // owner's upload, and from an entry the stranger owns into the owner's.
  await symlink(
    join(volume.root, storagePath),
    join(volume.root, ...EXERCISE_PATH.slice(0, -1), CROSSING_PNG),
  );
  strangersEntryId = await createInspiration(db, { userId: STRANGER.id });
  await mkdir(join(volume.root, "inspirations", strangersEntryId), { recursive: true });
  await symlink(
    join(volume.root, storagePath),
    join(volume.root, "inspirations", strangersEntryId, CROSSING_PNG),
  );

  /*
   * A real file at every spelling the allowlist refuses. On a case-insensitive
   * volume — macOS, where this suite usually runs, Docker Desktop bind mounts,
   * an SMB-preset TrueNAS dataset — `Inspirations/` already is `inspirations/`
   * and this write lands on the owner's own file. On a case-sensitive one it
   * makes a separate copy. Either way a route that let the name through would
   * find bytes to serve, so a refusal here is the rule refusing, not the
   * filesystem failing to find anything.
   */
  for (const area of [...PRIVATE_VARIANTS, ...PUBLIC_VARIANTS]) {
    const { segments } = variant(area);
    await mkdir(join(volume.root, ...segments.slice(0, -1)), { recursive: true });
    await writeFile(
      join(volume.root, ...segments),
      PRIVATE_VARIANTS.includes(area) ? PNG : GIF,
    );
  }
});

beforeEach(() => {
  signedIn = OWNER;
});

afterAll(async () => {
  await db
    .delete(inspirations)
    .where(inArray(inspirations.userId, [OWNER.id, STRANGER.id]));
  await db.delete(users).where(inArray(users.id, [OWNER.id, STRANGER.id]));
  await rm(volume.root, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
  await pool.end();
});

/** The URL the inbox hands the browser for the owner's file. */
async function emittedUrl(): Promise<string> {
  const detail = await getInspirationDetail(OWNER.id, entryId);
  const url = detail?.media?.url;
  if (url === undefined) throw new Error("the entry projected no media URL");
  return url;
}

describe("a private upload, asked for by its owner", () => {
  it("is served with a header that forbids every cache from keeping it", async () => {
    const response = await get(await emittedUrl());

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe(PRIVATE_NO_STORE);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await response.arrayBuffer())).toEqual(PNG);
  });

  /**
   * The inbox now emits a versioned URL, but a stored path, an old client's
   * rendered page and a bookmarked link all carry none. Both must reach the
   * same check and the same bytes.
   */
  it("is the same answer with and without the namespace query", async () => {
    const versioned = await emittedUrl();
    expect(versioned).toMatch(/\?v=2$/);
    const unversioned = versioned.replace(/\?.*$/, "");

    const withQuery = await get(versioned);
    const withoutQuery = await get(unversioned);

    expect(withQuery.status).toBe(200);
    expect(withoutQuery.status).toBe(200);
    expect(withoutQuery.headers.get("cache-control")).toBe(PRIVATE_NO_STORE);
    expect(Buffer.from(await withQuery.arrayBuffer())).toEqual(PNG);
    expect(Buffer.from(await withoutQuery.arrayBuffer())).toEqual(PNG);
  });
});

describe("a private upload, refused", () => {
  /**
   * The stranger is signed in, so this is the ownership check refusing — not
   * the session guard — and it must look exactly like an entry nobody has.
   */
  it("answers someone else's entry exactly as it answers a missing one", async () => {
    signedIn = STRANGER;
    const foreign = await observable(await get(await emittedUrl()));
    const missing = await observable(
      await get(`/media/inspirations/${uuidv7()}/${FILE}?v=2`),
    );

    expect(foreign.status).toBe(404);
    expect(foreign.body).toBe(Buffer.from("Not found").toString("base64"));
    expect(foreign).toEqual(missing);
    expect(new Map(foreign.headers).get("cache-control")).toBe(PRIVATE_NO_STORE);
  });

  it("answers every other refusal the same way, cache header included", async () => {
    const reference = await observable(
      await get(`/media/inspirations/${uuidv7()}/${FILE}`),
    );

    const refusals = [
      // The owner's own entry, with a file that is not there.
      `/media/inspirations/${entryId}/ffffffffffffffff.png?v=2`,
      // An id that is not a uuid at all.
      `/media/inspirations/not-a-uuid/${FILE}`,
      // Outside the volume. Encoded separators, because the URL parser folds
      // a bare `%2e%2e` segment away before any route sees it.
      "/media/inspirations/..%2F..%2Fetc%2Fpasswd.png",
      // A type the route does not serve.
      `/media/inspirations/${entryId}/${FILE.replace(".png", ".txt")}`,
      // The owner's own entry, with a directory where the file would be.
      `/media/inspirations/${entryId}/${DIRECTORY_PNG}`,
      // The owner's own entry, with a link out of the volume to a real file.
      `/media/inspirations/${entryId}/${LINK_PNG}`,
      // The same two under the public prefix.
      `/media/${[...EXERCISE_PATH.slice(0, -1), DIRECTORY_GIF].join("/")}`,
      `/media/${[...EXERCISE_PATH.slice(0, -1), LINK_GIF].join("/")}`,
      // A link from the public animations into the owner's own upload: inside
      // the volume, but past the owner check the private area needs.
      `/media/${[...EXERCISE_PATH.slice(0, -1), CROSSING_PNG].join("/")}`,
    ];

    for (const url of refusals) {
      expect({ url, answer: await observable(await get(url)) }).toEqual({
        url,
        answer: reference,
      });
    }
    expect(reference.status).toBe(404);
    expect(new Map(reference.headers).get("cache-control")).toBe(PRIVATE_NO_STORE);
  });

  it("does not follow a link from an entry the caller owns into someone else's", async () => {
    const reference = await observable(
      await get(`/media/inspirations/${uuidv7()}/${FILE}`),
    );
    signedIn = STRANGER;

    const crossing = await observable(
      await get(`/media/inspirations/${strangersEntryId}/${CROSSING_PNG}?v=2`),
    );

    expect(crossing).toEqual(reference);
  });

  /**
   * Privacy is decided by the first segment, and the file is opened on a
   * filesystem that may not care about case. So the route serves exactly two
   * first segments and refuses every other spelling before it looks anything
   * up — for the owner as much as for anyone, since a variant is never a URL
   * the app emits.
   */
  it.each([
    ["the stranger", STRANGER],
    ["the owner", OWNER],
  ])(
    "refuses a first segment it does not serve, to %s, before any lookup",
    async (_who, user) => {
      signedIn = user;
      const reference = await observable(
        await get(`/media/inspirations/${uuidv7()}/${FILE}`),
      );

      for (const area of [...PRIVATE_VARIANTS, ...PUBLIC_VARIANTS]) {
        const { url } = variant(area);
        ownerLookups.count = 0;
        const answer = await observable(await get(url));

        expect({ area, answer, lookups: ownerLookups.count }).toEqual({
          area,
          answer: reference,
          lookups: 0,
        });
      }
    },
  );

  it("forbids storing the answer to a caller with no session", async () => {
    signedIn = null;
    const response = await get(await emittedUrl());

    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe(PRIVATE_NO_STORE);
  });
});

describe("public dataset media", () => {
  it("stays cacheable forever, as the offline library needs", async () => {
    const response = await get(`/media/${EXERCISE_PATH.join("/")}`);

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe(PUBLIC_IMMUTABLE);
    expect(Buffer.from(await response.arrayBuffer())).toEqual(GIF);
  });

  /**
   * A missing public file is refused like a private one. There is nothing
   * private about the answer, but a stored 404 would keep answering after the
   * file arrived, and one refusal shape is what keeps the private ones
   * indistinguishable.
   */
  it("refuses a missing animation with the same uncacheable 404", async () => {
    const missing = await observable(
      await get("/media/exercises/0b7c2f5e-1c9a-4d2e-9f00-3a1b2c3d4e5f/gone.gif"),
    );
    const privateMissing = await observable(
      await get(`/media/inspirations/${uuidv7()}/${FILE}`),
    );

    expect(missing).toEqual(privateMissing);
  });
});
