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
import { findPlanningCandidatesByIds } from "@/server/repositories/planning-candidates";
import {
  decideCandidate,
  deleteInspiration,
  drainInspirations,
  getInspirationDetail,
  getInspirationList,
  nameCandidate,
  submitInspirationUrl,
  uploadInspirationMedia,
  type CandidateDecision,
  type InspirationServiceDeps,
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
      slug: "wobbly-bench-squeeze",
      modality: "bodyweight",
      // The user owns it: the importer reads a null `created_by` as its own row
      // and would overwrite it on the next workbook run.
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
        modality: "bodyweight",
        laterality: row.laterality,
        difficulty: row.difficulty,
        patternSlug: "squat",
        equipmentSlug: "bodyweight",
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
