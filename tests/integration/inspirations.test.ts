import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { asc, eq } from "drizzle-orm";
import { uuidv7 } from "uuidv7";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";

import { FakeGateway, type FakeGatewayFault } from "@/server/ai/gateway/fake-gateway";
import { db, pool } from "@/server/db/client";
import {
  aiRuns,
  equipment,
  exerciseAliases,
  exerciseEquipment,
  exerciseMovementPatterns,
  exerciseMuscles,
  exerciseSources,
  exerciseVariants,
  exercises,
  inspirationMedia,
  inspirations,
  movementPatterns,
  userEquipment,
  users,
} from "@/server/db/schema";
import type { RunCommand } from "@/server/media/processing/ffmpeg";
import { createTestOnlyPublicHttp } from "@/server/media/public-http";
import type { LookupFn, PublicHttp } from "@/server/media/resolvers/types";
import { aiRunWriter } from "@/server/repositories/ai-runs";
import {
  claimNextPending,
  decideCandidate as recordCandidateDecision,
} from "@/server/repositories/inspirations";
import { findPlanningCandidatesByIds } from "@/server/repositories/planning-candidates";
import {
  decideCandidate,
  deleteInspiration,
  drainInspirations,
  getInspirationDetail,
  getInspirationList,
  nameCandidate,
  processInspiration,
  submitInspirationSchema,
  submitInspirationUrl,
  uploadInspirationMedia,
  type CandidateDecision,
  type InspirationServiceDeps,
  type MatchingSnapshot,
} from "@/server/services/inspirations";
import {
  CATALOG,
  resetCatalog,
  seedCatalog,
  type SeededCatalog,
} from "../fixtures/exercise-catalog";
import { closeFixtures, startFixture, V4 } from "../support/loopback-http";

/**
 * The inspiration inbox end to end, against real Postgres.
 *
 * Nothing here reaches the network, a model or a subprocess: the transport, the
 * DNS lookup, the ffmpeg runner and the gateway are all injected — a link that
 * downloads is served from a loopback fixture through the transport's
 * test-only entry point — and the media root is a temporary directory. What is
 * left is exactly what cannot be checked without a database and a filesystem —
 * that a clip becomes candidates, that a candidate becomes a library row a
 * person chose, and that every way the pipeline can go wrong leaves the entry
 * in a state the screen can explain.
 *
 * The one rule worth stating twice: `resolved_exercise_id` is only ever written
 * by a decision. The ladder below scores an exact hit and still leaves the
 * candidate waiting for a person.
 */

/** A photo as far as the pipeline is concerned: bytes with an accepted type. */
const IMAGE_BYTES = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);
const VIDEO_BYTES = new Uint8Array([0, 0, 0, 24, 102, 116, 121, 112, 109, 112, 52, 50]);

/** A server with no ffmpeg: the failure mode a bare container starts in. */
const missingFfmpeg: RunCommand = () => {
  const error: Error & { code?: string } = new Error("spawn ffmpeg ENOENT");
  error.code = "ENOENT";
  return Promise.reject(error);
};

/** A runner that fails the test if a subprocess is started at all. */
const neverRun: RunCommand = () => {
  throw new Error("no subprocess may start for a refused upload");
};

const neverRequested: PublicHttp = () => {
  throw new Error("the resolver must not fetch this link");
};

const neverLookedUp: LookupFn = () => {
  throw new Error("the resolver must not resolve this host");
};

/** Admits the fixture's address and nothing else, not even a public one. */
const loopback = createTestOnlyPublicHttp({ loopback: ["127.0.0.1"] });

/**
 * The volume-relative path behind a media URL the service emitted.
 *
 * The URL carries a cache-namespace query the file on disk knows nothing
 * about, so the path is read off the parsed URL rather than the string.
 */
function storedPathOf(url: string | undefined): string {
  if (url === undefined) throw new Error("the entry stored no file");
  return decodeURIComponent(new URL(url, "http://localhost").pathname).replace(
    /^\/media\//,
    "",
  );
}

/** A media file on loopback, answering the HEAD and the GET the generic resolver sends. */
async function servesMedia(bytes: Uint8Array, mime: string): Promise<string> {
  const fixture = await startFixture("127.0.0.1", (req, res) => {
    res.writeHead(200, {
      "content-type": mime,
      "content-length": String(bytes.byteLength),
    });
    res.end(req.method === "HEAD" ? undefined : bytes);
  });
  return `http://media.example.test:${String(fixture.port)}/clip.mp4`;
}

/** The media volume for this file, thrown away when it finishes. */
const root = await mkdtemp(join(tmpdir(), "cyclefit-inbox-"));

let catalog: SeededCatalog;
let userId: string;
let otherUserId: string;

/** The catalog exercise every matching claim below is about. */
function seeded(): { id: string; name: string; slug: string } {
  const spec = CATALOG[0];
  const id = catalog.idByIndex[0];
  if (spec === undefined || id === undefined) {
    throw new Error("the fixture seeded no catalog");
  }

  return { id, name: spec.name, slug: spec.slug };
}

function deps(overrides: InspirationServiceDeps = {}): InspirationServiceDeps {
  return {
    gateway: new FakeGateway({ runs: aiRunWriter }),
    run: missingFfmpeg,
    mediaRoot: root,
    ...overrides,
  };
}

function withFault(fault: FakeGatewayFault): InspirationServiceDeps {
  return deps({ gateway: new FakeGateway({ runs: aiRunWriter, failWith: fault }) });
}

/** An entry with a photo attached, ready to be claimed. */
async function uploadPhoto(title: string | null): Promise<string> {
  const outcome = await uploadInspirationMedia(
    userId,
    {
      inspirationId: null,
      bytes: IMAGE_BYTES,
      mime: "image/png",
      title,
      notes: null,
    },
    deps(),
  );

  if (!outcome.ok) throw new Error(`upload refused: ${outcome.reason}`);
  return outcome.inspiration.id;
}

/**
 * An entry a platform link created, with the file the screen then asked for.
 *
 * The provenance claims below need a URL to cite, and a link a resolver cannot
 * fetch is exactly how the inbox acquires one.
 */
async function uploadPhotoAnswering(url: string): Promise<string> {
  const submitted = await submitInspirationUrl(
    userId,
    url,
    deps({ http: neverRequested, lookup: neverLookedUp }),
  );
  if (!submitted.ok) throw new Error(`submit refused: ${submitted.reason}`);

  const answered = await uploadInspirationMedia(
    userId,
    {
      inspirationId: submitted.inspiration.id,
      bytes: IMAGE_BYTES,
      mime: "image/png",
      title: null,
      notes: null,
    },
    deps(),
  );
  if (!answered.ok) throw new Error(`upload refused: ${answered.reason}`);

  return submitted.inspiration.id;
}

async function detailOf(inspirationId: string) {
  const detail = await getInspirationDetail(userId, inspirationId);
  if (detail === null) throw new Error("the entry could not be read back");
  return detail;
}

/** The single candidate of an entry, or a failure naming what was there instead. */
async function onlyCandidate(inspirationId: string) {
  const { candidates } = await detailOf(inspirationId);
  const candidate = candidates[0];

  if (candidates.length !== 1 || candidate === undefined) {
    throw new Error(`the entry holds ${String(candidates.length)} candidates`);
  }

  return candidate;
}

/** Names the exercise the person saw, then decides what to do about it. */
async function nameThenDecide(
  inspirationId: string,
  name: string,
  decision: CandidateDecision,
) {
  const named = await nameCandidate(userId, inspirationId, { name });
  if (!named.ok) throw new Error(`naming refused: ${named.reason}`);

  const candidate = await onlyCandidate(inspirationId);
  const decided = await decideCandidate(userId, candidate.id, decision, deps());
  if (!decided.ok) throw new Error(`decision refused: ${decided.reason}`);

  return decided;
}

async function runsOf() {
  return db
    .select({ task: aiRuns.task, status: aiRuns.status })
    .from(aiRuns)
    .where(eq(aiRuns.userId, userId))
    .orderBy(asc(aiRuns.startedAt));
}

/** Puts one piece of equipment in the user's gym, so the planner may use it. */
async function equip(slug: string): Promise<void> {
  const [item] = await db
    .select({ id: equipment.id })
    .from(equipment)
    .where(eq(equipment.slug, slug));
  if (item === undefined) throw new Error(`the fixture has no equipment ${slug}`);

  await db.insert(userEquipment).values({ userId, equipmentId: item.id });
}

async function createdExercise(exerciseId: string) {
  const [row] = await db.select().from(exercises).where(eq(exercises.id, exerciseId));
  if (row === undefined) throw new Error("the decision wrote no exercise");
  return row;
}

beforeEach(async () => {
  await db.delete(users);
  await resetCatalog();
  catalog = await seedCatalog();

  userId = uuidv7();
  otherUserId = uuidv7();
  await db.insert(users).values([
    { id: userId, username: "inspirations-1", displayName: "Inbox Owner" },
    { id: otherUserId, username: "inspirations-2", displayName: "Someone Else" },
  ]);
});

afterEach(closeFixtures);

afterAll(async () => {
  await db.delete(users);
  await resetCatalog();
  await rm(root, { recursive: true, force: true });
  await pool.end();
});

describe("a photo the person attached", () => {
  it("reads the exercise back and scores it against the library", async () => {
    const exercise = seeded();
    const inspirationId = await uploadPhoto(exercise.name);

    const stored = await detailOf(inspirationId);
    expect(stored.status).toBe("pending");
    expect(stored.needsUpload).toBe(false);
    // Named from the digest of its own bytes, under the entry it belongs to.
    expect(stored.media?.url).toMatch(
      new RegExp(`^/media/inspirations/${inspirationId}/[0-9a-f]{16}\\.png\\?v=2$`),
    );

    const relative = storedPathOf(stored.media?.url);
    await expect(stat(join(root, relative))).resolves.toMatchObject({
      size: IMAGE_BYTES.byteLength,
    });

    expect(await drainInspirations(userId, {}, deps())).toEqual({
      processed: [inspirationId],
    });

    const reviewed = await detailOf(inspirationId);
    expect(reviewed.status).toBe("needs_review");
    expect(reviewed.failureReason).toBeNull();

    const candidate = await onlyCandidate(inspirationId);
    expect(candidate.proposedName).toBe(exercise.name);
    expect(candidate.fromModel).toBe(true);
    expect(candidate.status).toBe("pending_review");

    // Scored, not resolved: the exact rung hit and the candidate still waits
    // for a person to say what to do about it.
    expect(candidate.matchResults?.confident).toBe(true);
    expect(candidate.matchResults?.ranked[0]).toMatchObject({
      exerciseId: exercise.id,
      rung: "exact",
      confident: true,
    });
    expect(candidate.matchedExercises).toEqual([
      { id: exercise.id, name: exercise.name, slug: exercise.slug },
    ]);
    expect(candidate.resolvedExercise).toBeNull();

    // The analysis is one accounted-for model call.
    expect(await runsOf()).toEqual([{ task: "media_analysis", status: "succeeded" }]);
  });

  it("claims each entry once, so a second drain finds no work", async () => {
    const inspirationId = await uploadPhoto(seeded().name);

    expect((await drainInspirations(userId, {}, deps())).processed).toEqual([
      inspirationId,
    ]);
    expect(await drainInspirations(userId, {}, deps())).toEqual({ processed: [] });
    expect(await onlyCandidate(inspirationId)).toBeDefined();
  });

  it("stops at the per-call limit rather than owning the whole inbox", async () => {
    await uploadPhoto("First clip");
    await uploadPhoto("Second clip");
    await uploadPhoto("Third clip");

    const drained = await drainInspirations(userId, { limit: 2 }, deps());

    expect(drained.processed).toHaveLength(2);
    expect(
      (await getInspirationList(userId)).filter((entry) => entry.status === "pending"),
    ).toHaveLength(1);
  });
});

describe("a link the person pasted", () => {
  it("asks for the file on a platform link without touching the network", async () => {
    const submitted = await submitInspirationUrl(
      userId,
      "https://www.instagram.com/reel/abc123/",
      deps({ http: neverRequested, lookup: neverLookedUp }),
    );
    if (!submitted.ok) throw new Error(`submit refused: ${submitted.reason}`);

    expect(submitted.inspiration).toMatchObject({
      resolver: "instagram",
      needsUpload: true,
      media: null,
    });

    // Nothing to analyse until the bytes arrive: the drain leaves it alone.
    expect(await drainInspirations(userId, {}, deps())).toEqual({ processed: [] });

    const answered = await uploadInspirationMedia(
      userId,
      {
        inspirationId: submitted.inspiration.id,
        bytes: IMAGE_BYTES,
        mime: "image/png",
        title: seeded().name,
        notes: "Filmed from the side.",
      },
      deps(),
    );
    if (!answered.ok) throw new Error(`upload refused: ${answered.reason}`);

    expect(answered.inspiration.needsUpload).toBe(false);
    expect(answered.inspiration.status).toBe("pending");
    expect((await drainInspirations(userId, {}, deps())).processed).toEqual([
      submitted.inspiration.id,
    ]);
  });

  it("keeps a title typed for the link, over whatever the link would give", async () => {
    const submitted = await submitInspirationUrl(
      userId,
      submitInspirationSchema.parse({
        url: "https://www.instagram.com/reel/typed123/",
        title: "  Banded pull-apart  ",
      }),
      deps({ http: neverRequested, lookup: neverLookedUp }),
    );
    if (!submitted.ok) throw new Error(`submit refused: ${submitted.reason}`);

    expect(submitted.inspiration.title).toBe("Banded pull-apart");
    const [row] = await db
      .select({ title: inspirations.title })
      .from(inspirations)
      .where(eq(inspirations.id, submitted.inspiration.id));
    expect(row?.title).toBe("Banded pull-apart");
  });

  it("keeps a typed title over a title the fetched link does give", async () => {
    const http = { http: loopback, lookup: () => Promise.resolve(V4) };
    // The same link untitled first, so the title being beaten is a real one.
    const fetched = await submitInspirationUrl(
      userId,
      await servesMedia(VIDEO_BYTES, "video/mp4"),
      deps(http),
    );
    if (!fetched.ok) throw new Error(`submit refused: ${fetched.reason}`);
    expect(fetched.inspiration.title).toBe("clip");

    const typed = await submitInspirationUrl(
      userId,
      submitInspirationSchema.parse({
        url: await servesMedia(VIDEO_BYTES, "video/mp4"),
        title: "Banded pull-apart",
      }),
      deps(http),
    );
    if (!typed.ok) throw new Error(`submit refused: ${typed.reason}`);

    expect(typed.inspiration.title).toBe("Banded pull-apart");
    const [row] = await db
      .select({ title: inspirations.title })
      .from(inspirations)
      .where(eq(inspirations.id, typed.inspiration.id));
    expect(row?.title).toBe("Banded pull-apart");
  });

  it("names a link without a typed title exactly as it did before", async () => {
    const link = "https://www.instagram.com/reel/untitled123/";
    const asText = await submitInspirationUrl(
      userId,
      link,
      deps({ http: neverRequested, lookup: neverLookedUp }),
    );
    const withoutTitle = await submitInspirationUrl(
      userId,
      submitInspirationSchema.parse({ url: link }),
      deps({ http: neverRequested, lookup: neverLookedUp }),
    );
    const withNull = await submitInspirationUrl(
      userId,
      submitInspirationSchema.parse({ url: link, title: null }),
      deps({ http: neverRequested, lookup: neverLookedUp }),
    );
    if (!asText.ok || !withoutTitle.ok || !withNull.ok)
      throw new Error("submit refused");

    expect(withoutTitle.inspiration.title).toBe(asText.inspiration.title);
    expect(withNull.inspiration.title).toBe(asText.inspiration.title);
  });

  it("accepts the title shape an upload accepts, and nothing longer", () => {
    const url = "https://example.com/clip";
    expect(submitInspirationSchema.parse({ url }).title).toBeUndefined();
    expect(
      submitInspirationSchema.safeParse({ url, title: "x".repeat(200) }).success,
    ).toBe(true);
    expect(
      submitInspirationSchema.safeParse({ url, title: "x".repeat(201) }).success,
    ).toBe(false);
    expect(submitInspirationSchema.safeParse({ url, title: "   " }).success).toBe(
      false,
    );
    expect(submitInspirationSchema.safeParse({ url, extra: 1 }).success).toBe(false);
  });

  it("stores the bytes a fetchable link served", async () => {
    const submitted = await submitInspirationUrl(
      userId,
      await servesMedia(VIDEO_BYTES, "video/mp4"),
      deps({ http: loopback, lookup: () => Promise.resolve(V4) }),
    );
    if (!submitted.ok) throw new Error(`submit refused: ${submitted.reason}`);

    expect(submitted.inspiration.status).toBe("pending");
    expect(submitted.inspiration.needsUpload).toBe(false);
    expect(submitted.inspiration.media?.kind).toBe("video");

    // The card the write endpoint answers with emits the namespace too.
    expect(submitted.inspiration.media?.url).toMatch(/\?v=2$/);
    const relative = storedPathOf(submitted.inspiration.media?.url);
    await expect(stat(join(root, relative))).resolves.toMatchObject({
      size: VIDEO_BYTES.byteLength,
    });

    const [media] = await db
      .select({ source: inspirationMedia.source, mime: inspirationMedia.mime })
      .from(inspirationMedia)
      .where(eq(inspirationMedia.inspirationId, submitted.inspiration.id));
    expect(media).toEqual({ source: "url_resolved", mime: "video/mp4" });
  });

  it("refuses a link whose bytes are not the media type it declared", async () => {
    const link = await servesMedia(
      new TextEncoder().encode("<!doctype html><title>not a video</title>"),
      "video/mp4",
    );

    expect(
      await submitInspirationUrl(
        userId,
        link,
        deps({ http: loopback, lookup: () => Promise.resolve(V4) }),
      ),
    ).toEqual({ ok: false, reason: "unsupported_type" });

    expect(await db.select().from(inspirations)).toEqual([]);
    expect(await db.select().from(inspirationMedia)).toEqual([]);
  });

  it("refuses a host inside the network without storing anything", async () => {
    expect(
      await submitInspirationUrl(
        userId,
        "http://192.168.1.1/clip.mp4",
        deps({ http: neverRequested, lookup: neverLookedUp }),
      ),
    ).toEqual({ ok: false, reason: "private_host" });

    expect(await getInspirationList(userId)).toEqual([]);
    expect(await db.select().from(inspirations)).toEqual([]);
  });
});

describe("a deployment with no model", () => {
  it("leaves the entry for the person to name, then matches what they typed", async () => {
    const exercise = seeded();
    const inspirationId = await uploadPhoto(null);

    expect(
      (await drainInspirations(userId, {}, deps({ gateway: null }))).processed,
    ).toEqual([inspirationId]);

    const waiting = await detailOf(inspirationId);
    expect(waiting.status).toBe("needs_review");
    expect(waiting.candidates).toEqual([]);
    expect(waiting.failureReason).toBeNull();
    // Nothing was called, so nothing is billed.
    expect(await runsOf()).toEqual([]);

    const named = await nameCandidate(userId, inspirationId, { name: exercise.name });
    if (!named.ok) throw new Error(`naming refused: ${named.reason}`);

    const candidate = await onlyCandidate(inspirationId);
    expect(candidate.fromModel).toBe(false);
    expect(candidate.confidence).toBe(1);
    expect(candidate.matchResults?.ranked[0]).toMatchObject({
      exerciseId: exercise.id,
      rung: "exact",
    });
  });
});

describe("deciding what a candidate is", () => {
  it("links it to the exercise it already was", async () => {
    const exercise = seeded();
    const inspirationId = await uploadPhoto(null);
    await drainInspirations(userId, {}, deps({ gateway: null }));

    const decided = await nameThenDecide(inspirationId, exercise.name, {
      outcome: "link",
      exerciseId: exercise.id,
    });

    expect(decided.exerciseId).toBe(exercise.id);
    expect(decided.inspiration.status).toBe("approved");
    expect(decided.inspiration.candidates[0]).toMatchObject({
      status: "linked",
      resolvedExercise: { id: exercise.id, name: exercise.name },
    });
    expect(decided.inspiration.candidates[0]?.decidedAt).not.toBeNull();
  });

  it("teaches the library the words the person used for it", async () => {
    const exercise = seeded();
    const inspirationId = await uploadPhoto(null);
    await drainInspirations(userId, {}, deps({ gateway: null }));

    await nameThenDecide(inspirationId, "Wobbly Bench Squeeze", {
      outcome: "link",
      exerciseId: exercise.id,
    });

    // The point of the alias: the next clip described in those words matches
    // at the alias rung instead of asking the person again.
    const aliases = await db
      .select({
        alias: exerciseAliases.alias,
        normalizedAlias: exerciseAliases.normalizedAlias,
        source: exerciseAliases.source,
      })
      .from(exerciseAliases)
      .where(eq(exerciseAliases.exerciseId, exercise.id));

    expect(aliases).toContainEqual({
      alias: "Wobbly Bench Squeeze",
      normalizedAlias: "wobbly-bench-squeeze",
      source: "inspiration",
    });
  });

  it("creates the exercise the person owns, citing the clip it came from", async () => {
    const link = "https://www.instagram.com/reel/wobbly/";
    const inspirationId = await uploadPhotoAnswering(link);
    await drainInspirations(userId, {}, deps({ gateway: null }));

    const decided = await nameThenDecide(inspirationId, "Wobbly Bench Squeeze", {
      outcome: "create_new",
      modality: "bodyweight",
      movementPatternSlug: "squat",
      muscleSlugs: ["quadriceps"],
      equipmentSlugs: ["bodyweight"],
    });
    if (decided.exerciseId === null) throw new Error("the decision created nothing");

    const row = await createdExercise(decided.exerciseId);
    expect(row).toMatchObject({
      name: "Wobbly Bench Squeeze",
      slug: expect.stringMatching(/^wobbly-bench-squeeze-[a-z0-9]{6}$/),
      modality: "bodyweight",
      // The user owns it: the importer reads a null `created_by` as its own row
      // and would overwrite it on the next catalog import.
      createdBy: userId,
    });

    if (row.sourceId === null) throw new Error("the exercise cites no source");
    const [source] = await db
      .select({ kind: exerciseSources.kind, url: exerciseSources.url })
      .from(exerciseSources)
      .where(eq(exerciseSources.id, row.sourceId));
    // The clip is the source, so the row points back at the link it came from.
    expect(source).toEqual({ kind: "inspiration", url: link });

    // The taxonomy is the decision's, not the model's reading of the frames.
    const muscles = await db
      .select({ role: exerciseMuscles.role })
      .from(exerciseMuscles)
      .where(eq(exerciseMuscles.exerciseId, row.id));
    expect(muscles).toEqual([{ role: "primary" }]);

    const kit = await db
      .select({ role: exerciseEquipment.role })
      .from(exerciseEquipment)
      .where(eq(exerciseEquipment.exerciseId, row.id));
    expect(kit).toEqual([{ role: "primary" }]);

    // The pattern is what makes it plannable rather than library-only: the
    // planner's pool joins the rank-1 row and offers nothing without it.
    const patterns = await db
      .select({ slug: movementPatterns.slug, rank: exerciseMovementPatterns.rank })
      .from(exerciseMovementPatterns)
      .innerJoin(
        movementPatterns,
        eq(movementPatterns.id, exerciseMovementPatterns.movementPatternId),
      )
      .where(eq(exerciseMovementPatterns.exerciseId, row.id));
    expect(patterns).toEqual([{ slug: "squat", rank: 1 }]);

    await equip("bodyweight");
    expect(await findPlanningCandidatesByIds(userId, [row.id])).toEqual([
      {
        exerciseId: row.id,
        name: "Wobbly Bench Squeeze",
        slug: row.slug,
        modality: "bodyweight",
        assisted: false,
        laterality: row.laterality,
        difficulty: row.difficulty,
        patternSlug: "squat",
        equipmentSlug: "bodyweight",
        // Written with a primary muscle only, which is what the planner reads
        // when an exercise has no target group.
        targetMuscles: ["quadriceps"],
      },
    ]);

    expect(decided.inspiration.status).toBe("approved");
    expect(decided.inspiration.candidates[0]?.status).toBe("created_new");
  });

  it("records a variant against the exercise it varies", async () => {
    const exercise = seeded();
    const inspirationId = await uploadPhoto(null);
    await drainInspirations(userId, {}, deps({ gateway: null }));

    const decided = await nameThenDecide(inspirationId, "Paused Wobbly Push", {
      outcome: "create_variant",
      baseExerciseId: exercise.id,
      relationship: "variation",
      modality: "bodyweight",
      movementPatternSlug: "squat",
      muscleSlugs: ["quadriceps"],
      equipmentSlugs: [],
    });

    const [variant] = await db
      .select({
        baseExerciseId: exerciseVariants.baseExerciseId,
        variantExerciseId: exerciseVariants.variantExerciseId,
        relationship: exerciseVariants.relationship,
      })
      .from(exerciseVariants);

    expect(variant).toEqual({
      baseExerciseId: exercise.id,
      variantExerciseId: decided.exerciseId,
      relationship: "variation",
    });
    expect(decided.inspiration.candidates[0]?.status).toBe("created_variant");
  });

  it("refuses a name the library already holds", async () => {
    const exercise = seeded();
    const inspirationId = await uploadPhoto(null);
    await drainInspirations(userId, {}, deps({ gateway: null }));

    const named = await nameCandidate(userId, inspirationId, { name: exercise.name });
    if (!named.ok) throw new Error(`naming refused: ${named.reason}`);
    const candidate = await onlyCandidate(inspirationId);

    expect(
      await decideCandidate(
        userId,
        candidate.id,
        {
          outcome: "create_new",
          modality: "bodyweight",
          movementPatternSlug: "squat",
          muscleSlugs: ["quadriceps"],
          equipmentSlugs: [],
        },
        deps(),
      ),
    ).toEqual({ ok: false, reason: "slug_taken" });

    // Refused, not half-applied: the candidate is still waiting.
    expect((await onlyCandidate(inspirationId)).status).toBe("pending_review");
  });

  it("refuses a pattern the planner has never heard of", async () => {
    const inspirationId = await uploadPhoto(null);
    await drainInspirations(userId, {}, deps({ gateway: null }));

    const named = await nameCandidate(userId, inspirationId, { name: "Wobbly Push" });
    if (!named.ok) throw new Error(`naming refused: ${named.reason}`);
    const candidate = await onlyCandidate(inspirationId);

    // A bucket that does not exist would leave the exercise unplannable, which
    // is the one thing approving it was for — so it is a refusal, not a warning.
    expect(
      await decideCandidate(
        userId,
        candidate.id,
        {
          outcome: "create_new",
          modality: "bodyweight",
          movementPatternSlug: "levitation",
          muscleSlugs: ["quadriceps"],
          equipmentSlugs: [],
        },
        deps(),
      ),
    ).toEqual({ ok: false, reason: "unknown_taxonomy" });

    expect(
      await db.select().from(exercises).where(eq(exercises.createdBy, userId)),
    ).toEqual([]);
    expect((await onlyCandidate(inspirationId)).status).toBe("pending_review");
  });

  it("refuses a muscle that does not exist and a candidate already decided", async () => {
    const inspirationId = await uploadPhoto(null);
    await drainInspirations(userId, {}, deps({ gateway: null }));

    const named = await nameCandidate(userId, inspirationId, { name: "Wobbly Push" });
    if (!named.ok) throw new Error(`naming refused: ${named.reason}`);
    const candidate = await onlyCandidate(inspirationId);

    expect(
      await decideCandidate(
        userId,
        candidate.id,
        {
          outcome: "create_new",
          modality: "bodyweight",
          movementPatternSlug: "squat",
          muscleSlugs: ["nonexistent-muscle"],
          equipmentSlugs: [],
        },
        deps(),
      ),
    ).toEqual({ ok: false, reason: "unknown_taxonomy" });

    expect(
      await decideCandidate(userId, candidate.id, { outcome: "reject" }, deps()),
    ).toMatchObject({ ok: true });

    // A second decision would either duplicate a library row or orphan one.
    expect(
      await decideCandidate(userId, candidate.id, { outcome: "reject" }, deps()),
    ).toEqual({ ok: false, reason: "already_decided" });
  });

  it("marks the entry rejected once every candidate was turned down", async () => {
    const inspirationId = await uploadPhoto(seeded().name);
    await drainInspirations(userId, {}, deps());

    const candidate = await onlyCandidate(inspirationId);
    const decided = await decideCandidate(
      userId,
      candidate.id,
      { outcome: "reject" },
      deps(),
    );
    if (!decided.ok) throw new Error(`decision refused: ${decided.reason}`);

    expect(decided.exerciseId).toBeNull();
    expect(decided.inspiration.status).toBe("rejected");
    expect(decided.inspiration.candidates[0]?.status).toBe("rejected");
  });

  it("answers another user's candidate as missing", async () => {
    const inspirationId = await uploadPhoto(seeded().name);
    await drainInspirations(userId, {}, deps());
    const candidate = await onlyCandidate(inspirationId);

    expect(
      await decideCandidate(otherUserId, candidate.id, { outcome: "reject" }, deps()),
    ).toEqual({ ok: false, reason: "not_found" });
    expect(await getInspirationDetail(otherUserId, inspirationId)).toBeNull();
  });

  it("lets only one of two simultaneous decisions create the exercise", async () => {
    const inspirationId = await uploadPhoto(null);
    await drainInspirations(userId, {}, deps({ gateway: null }));
    const named = await nameCandidate(userId, inspirationId, {
      name: "Twin Tap Press",
    });
    if (!named.ok) throw new Error(`naming refused: ${named.reason}`);
    const candidate = await onlyCandidate(inspirationId);

    const create: CandidateDecision = {
      outcome: "create_new",
      modality: "bodyweight",
      movementPatternSlug: "squat",
      muscleSlugs: ["quadriceps"],
      equipmentSlugs: ["bodyweight"],
    };

    const outcomes = await Promise.all([
      decideCandidate(userId, candidate.id, create, deps()),
      decideCandidate(userId, candidate.id, create, deps()),
    ]);

    expect(outcomes.filter((outcome) => outcome.ok)).toHaveLength(1);
    expect(outcomes.find((outcome) => !outcome.ok)).toEqual({
      ok: false,
      reason: "already_decided",
    });

    const made = await db
      .select({ id: exercises.id })
      .from(exercises)
      .where(eq(exercises.name, "Twin Tap Press"));
    expect(made).toHaveLength(1);
  });

  it("writes a decision once: the settling update only matches a pending candidate", async () => {
    const inspirationId = await uploadPhoto(null);
    await drainInspirations(userId, {}, deps({ gateway: null }));
    const named = await nameCandidate(userId, inspirationId, { name: "Once Only Row" });
    if (!named.ok) throw new Error(`naming refused: ${named.reason}`);
    const candidate = await onlyCandidate(inspirationId);

    const first = await recordCandidateDecision(db, candidate.id, {
      status: "rejected",
      decidedAt: new Date("2026-10-17T10:00:00Z"),
    });
    const second = await recordCandidateDecision(db, candidate.id, {
      status: "linked",
      resolvedExerciseId: seeded().id,
      decidedAt: new Date("2026-10-17T11:00:00Z"),
    });

    expect([first, second]).toEqual([true, false]);
    expect((await onlyCandidate(inspirationId)).status).toBe("rejected");
  });
});

describe("an analysis that did not work out", () => {
  it("leaves an unreadable answer for the person to name, and says which", async () => {
    const inspirationId = await uploadPhoto(seeded().name);

    await drainInspirations(userId, {}, withFault("zod"));

    const entry = await detailOf(inspirationId);
    // Not `failed`: the media is fine and naming the exercise by hand is still
    // open, which is the fallback every AI feature here has.
    expect(entry.status).toBe("needs_review");
    expect(entry.failureReason).toBe("analysis_invalid");
    expect(entry.candidates).toEqual([]);
    expect(await runsOf()).toEqual([
      { task: "media_analysis", status: "failed_validation" },
    ]);
  });

  it("separates a model that never answered from one that answered badly", async () => {
    const inspirationId = await uploadPhoto(seeded().name);

    await drainInspirations(userId, {}, withFault("timeout"));

    const entry = await detailOf(inspirationId);
    expect(entry.status).toBe("needs_review");
    expect(entry.failureReason).toBe("analysis_failed");
    expect(await runsOf()).toEqual([{ task: "media_analysis", status: "timeout" }]);
  });

  it("says the frames held no exercise rather than inventing one", async () => {
    const inspirationId = await uploadPhoto(seeded().name);

    await drainInspirations(userId, {}, withFault("empty_analysis"));

    const entry = await detailOf(inspirationId);
    expect(entry.status).toBe("needs_review");
    expect(entry.failureReason).toBe("analysis_empty");
    expect(entry.candidates).toEqual([]);
    // A valid answer, and an accounted-for call.
    expect(await runsOf()).toEqual([{ task: "media_analysis", status: "succeeded" }]);
  });

  it("keeps the entry reviewable when the model call throws", async () => {
    const inspirationId = await uploadPhoto(seeded().name);
    const throwing = new FakeGateway({ runs: aiRunWriter });
    throwing.analyzeExerciseMedia = () => Promise.reject(new Error("gateway down"));

    await drainInspirations(userId, {}, deps({ gateway: throwing }));

    // The frames were fine, so the person is not told to attach another file.
    const entry = await detailOf(inspirationId);
    expect(entry.status).toBe("needs_review");
    expect(entry.failureReason).toBe("analysis_failed");
  });

  it("keeps saved candidates when scoring them fails afterwards", async () => {
    const inspirationId = await uploadPhoto(seeded().name);
    const claimed = await claimNextPending(userId, new Date());
    if (claimed === null) throw new Error("nothing to claim");

    const brokenCatalog: MatchingSnapshot = {
      catalog: () => Promise.reject(new Error("catalog unavailable")),
      taxonomy: () =>
        Promise.resolve({ muscles: [], equipment: [], movementPatterns: [] }),
    };
    await processInspiration(userId, claimed, deps(), brokenCatalog);

    const entry = await detailOf(inspirationId);
    expect(entry.status).toBe("needs_review");
    expect(entry.failureReason).toBeNull();
    expect(entry.candidates).toHaveLength(1);
  });

  it("names a missing ffmpeg rather than a corrupt file", async () => {
    const uploaded = await uploadInspirationMedia(
      userId,
      {
        inspirationId: null,
        bytes: VIDEO_BYTES,
        mime: "video/mp4",
        title: "A clip this server cannot read",
        notes: null,
      },
      deps(),
    );
    if (!uploaded.ok) throw new Error(`upload refused: ${uploaded.reason}`);

    // The upload still succeeded: the probe is best-effort, and losing the file
    // over a missing subprocess would be the worse trade.
    expect(uploaded.inspiration.media?.durationSeconds).toBeNull();

    await drainInspirations(userId, {}, deps());

    const entry = await detailOf(uploaded.inspiration.id);
    // A different sentence for the user than "that file is unreadable": the
    // entry is fine, the server just cannot read video.
    expect(entry.status).toBe("failed");
    expect(entry.failureReason).toBe("ffmpeg_unavailable");
    expect(await runsOf()).toEqual([]);
  });

  it("refuses a type it has nowhere to store", async () => {
    expect(
      await uploadInspirationMedia(
        userId,
        {
          inspirationId: null,
          bytes: IMAGE_BYTES,
          mime: "application/pdf",
          title: null,
          notes: null,
        },
        deps(),
      ),
    ).toEqual({ ok: false, reason: "unsupported_type" });

    expect(await db.select().from(inspirations)).toEqual([]);
  });
});

describe("an upload whose bytes disagree with its declared type", () => {
  const TEXT = new TextEncoder().encode("#!/bin/sh\necho this is not a clip\n");

  it.each(["video/mp4", "image/png", "video/webm"])(
    "refuses a text file declared as %s before anything is written",
    async (mime) => {
      expect(
        await uploadInspirationMedia(
          userId,
          { inspirationId: null, bytes: TEXT, mime, title: "Sneaky", notes: null },
          deps({ run: neverRun }),
        ),
      ).toEqual({ ok: false, reason: "unsupported_type" });

      expect(await db.select().from(inspirations)).toEqual([]);
      expect(await db.select().from(inspirationMedia)).toEqual([]);
    },
  );

  it("refuses a real image declared as a video, without probing it", async () => {
    expect(
      await uploadInspirationMedia(
        userId,
        {
          inspirationId: null,
          bytes: IMAGE_BYTES,
          mime: "video/mp4",
          title: null,
          notes: null,
        },
        deps({ run: neverRun }),
      ),
    ).toEqual({ ok: false, reason: "unsupported_type" });

    expect(await db.select().from(inspirations)).toEqual([]);
  });

  it("does not replace the file of an existing entry", async () => {
    const inspirationId = await uploadPhoto(seeded().name);
    const before = (await detailOf(inspirationId)).media;

    expect(
      await uploadInspirationMedia(
        userId,
        { inspirationId, bytes: TEXT, mime: "image/png", title: null, notes: null },
        deps({ run: neverRun }),
      ),
    ).toEqual({ ok: false, reason: "unsupported_type" });

    expect((await detailOf(inspirationId)).media).toEqual(before);
  });
});

describe("attaching a file to an entry", () => {
  it("is refused while the entry is being analysed", async () => {
    const inspirationId = await uploadPhoto(seeded().name);
    const before = (await detailOf(inspirationId)).media;
    await db
      .update(inspirations)
      .set({ status: "processing" })
      .where(eq(inspirations.id, inspirationId));

    const outcome = await uploadInspirationMedia(
      userId,
      {
        inspirationId,
        bytes: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 9, 9, 9, 9]),
        mime: "image/png",
        title: "Replacement",
        notes: null,
      },
      deps(),
    );

    expect(outcome).toEqual({ ok: false, reason: "processing" });
    const after = await detailOf(inspirationId);
    expect(after.status).toBe("processing");
    expect(after.media?.url).toBe(before?.url);
  });

  it("is refused when the analysis claims the entry while the file is still being stored", async () => {
    const inspirationId = await uploadPhoto(seeded().name);

    let claimed!: () => void;
    const started = new Promise<void>((resolve) => {
      claimed = resolve;
    });
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });

    // A drain that has claimed the row but not yet committed: the upload's first
    // look at the status still reads `pending`, and only the row lock it waits
    // on can tell it otherwise.
    const claim = db.transaction(async (tx) => {
      await tx
        .update(inspirations)
        .set({ status: "processing" })
        .where(eq(inspirations.id, inspirationId));
      claimed();
      await held;
    });
    await started;

    const upload = uploadInspirationMedia(
      userId,
      {
        inspirationId,
        bytes: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 7, 7, 7, 7]),
        mime: "image/png",
        title: "Late replacement",
        notes: null,
      },
      deps(),
    );
    await new Promise((resolve) => setTimeout(resolve, 200));
    release();
    await claim;

    expect(await upload).toEqual({ ok: false, reason: "processing" });
    const [row] = await db
      .select({ title: inspirations.title, status: inspirations.status })
      .from(inspirations)
      .where(eq(inspirations.id, inspirationId));
    expect(row?.status).toBe("processing");
    expect(row?.title).not.toBe("Late replacement");
  });

  it("still replaces the file of an entry that is waiting for review", async () => {
    const inspirationId = await uploadPhoto(null);
    await drainInspirations(userId, {}, deps({ gateway: null }));

    const outcome = await uploadInspirationMedia(
      userId,
      {
        inspirationId,
        bytes: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 5, 5, 5, 5]),
        mime: "image/png",
        title: "Better clip",
        notes: null,
      },
      deps(),
    );

    expect(outcome).toMatchObject({ ok: true });
    expect((await detailOf(inspirationId)).status).toBe("pending");
  });
});

describe("deleting an entry", () => {
  it("takes its candidates and its file with it", async () => {
    const inspirationId = await uploadPhoto(seeded().name);
    await drainInspirations(userId, {}, deps());

    const relative = storedPathOf((await detailOf(inspirationId)).media?.url);
    await expect(stat(join(root, relative))).resolves.toBeDefined();

    expect(await deleteInspiration(userId, inspirationId, deps())).toEqual({
      ok: true,
    });

    expect(await getInspirationList(userId)).toEqual([]);
    expect(await db.select().from(inspirationMedia)).toEqual([]);
    await expect(stat(join(root, relative))).rejects.toThrow();

    // The analysis stays in the ledger: what was spent was spent.
    expect(await runsOf()).toHaveLength(1);
  });

  it("leaves another user's entry alone", async () => {
    const inspirationId = await uploadPhoto(seeded().name);

    expect(await deleteInspiration(otherUserId, inspirationId, deps())).toEqual({
      ok: false,
      reason: "not_found",
    });
    expect(await getInspirationList(userId)).toHaveLength(1);
  });
});
