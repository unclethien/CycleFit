import { eq, inArray, sql } from "drizzle-orm";
import { uuidv7 } from "uuidv7";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import type { MatchResults, NormalizedCandidate } from "@/lib/inspiration/contract";
import { db, pool } from "@/server/db/client";
import {
  exerciseCandidates,
  exercises,
  plannedExercises,
  trainingCycles,
  users,
  workoutDays,
} from "@/server/db/schema";
import {
  attachMedia,
  claimNextPending,
  clearNeedsUpload,
  createInspiration,
  decideCandidate,
  deleteInspiration,
  findCandidate,
  findInspiration,
  findInspirationOwner,
  insertCandidates,
  insertSegments,
  listApprovedInspirationExercises,
  listInspirations,
  rollUpInspirationStatus,
  setInspirationStatus,
  updateCandidateMatching,
} from "@/server/repositories/inspirations";
import { addDays } from "../fixtures/local-dates";

/**
 * The inspiration inbox's storage layer against a real Postgres.
 *
 * Four things here cannot be checked without a database, and each is a place
 * where being wrong is silent rather than loud.
 *
 * Claiming work: `FOR UPDATE SKIP LOCKED` and the reclaim window are SQL, so
 * "the same clip is never analysed twice" and "a drain that died does not strand
 * its row forever" are claims only Postgres can answer.
 *
 * The roll-up: an entry's status is derived from its candidates, and the three
 * rules have to hold for a half-decided entry, not only for a tidy one.
 *
 * The jsonb rule: a stored envelope this build cannot parse must come back as
 * null rather than throwing, because the alternative is a review screen the
 * user cannot open at all.
 *
 * And the offer query, whose whole content is an anti-join: an exercise the
 * planner already used must stop being news, and it is the date comparison that
 * decides.
 */

const EXERCISE_SLUGS = ["inbox-air-squat-variation", "inbox-sled-drag"] as const;

const NORMALIZED: NormalizedCandidate = {
  name: "Air Squat Variation",
  slug: "air-squat-variation",
  movementPatternSlug: "squat",
  primaryMuscleSlugs: ["quadriceps"],
  secondaryMuscleSlugs: [],
  equipmentSlugs: ["bodyweight"],
  unresolved: [{ field: "equipment", value: "a wobbly bench" }],
};

let userId: string;
let otherUserId: string;
let squatId: string;
let dragId: string;

function matchResultsFor(exerciseId: string): MatchResults {
  return {
    schemaVersion: 1,
    rungs: [{ rung: "exact", outcome: "hit", matches: [{ exerciseId, score: 1 }] }],
    ranked: [{ exerciseId, score: 1, rung: "exact", confident: true }],
    confident: true,
  };
}

/**
 * The id at `index` of what an insert returned, or a failure naming the gap.
 *
 * The repository hands back ids positionally, and reading them with `?? ""`
 * would turn a short list into a query against an empty string rather than a
 * test that says what went wrong.
 */
function idAt(ids: string[], index: number): string {
  const id = ids[index];
  if (id === undefined) {
    throw new Error(`insert returned no id at index ${String(index)}`);
  }
  return id;
}

async function seedExercise(slug: string, name: string): Promise<string> {
  const id = uuidv7();
  await db.insert(exercises).values({ id, name, slug, modality: "bodyweight" });
  return id;
}

/** A cycle starting on `startsOn` with `exerciseId` planned on its first day. */
async function seedPlannedCycle(
  ownerId: string,
  exerciseId: string,
  startsOn: string,
): Promise<void> {
  const cycleId = uuidv7();
  await db.insert(trainingCycles).values({
    id: cycleId,
    userId: ownerId,
    status: "draft",
    startsOn,
    endsOn: addDays(startsOn, 13),
  });

  const workoutDayId = uuidv7();
  await db.insert(workoutDays).values({ id: workoutDayId, cycleId, dayOffset: 0 });
  await db.insert(plannedExercises).values({
    id: uuidv7(),
    workoutDayId,
    exerciseId,
    position: 0,
    sets: 3,
    repMin: 8,
    repMax: 12,
  });
}

/** An entry with a stored file, which is what makes it claimable. */
async function seedEntryWithMedia(
  ownerId: string,
  options: { title?: string; needsUpload?: boolean } = {},
): Promise<{ inspirationId: string; mediaId: string }> {
  const inspirationId = await createInspiration(db, {
    userId: ownerId,
    title: options.title ?? "Air Squat Variation",
    sourceUrl: "https://example.test/clip.mp4",
    resolver: "generic",
    needsUpload: options.needsUpload ?? false,
  });

  const mediaId = await attachMedia(db, {
    inspirationId,
    kind: "video",
    storagePath: `inspirations/${inspirationId}/0123456789abcdef.mp4`,
    mime: "video/mp4",
    sizeBytes: 2_048,
    durationSeconds: 18,
    width: 720,
    height: 1280,
    source: "upload",
  });

  return { inspirationId, mediaId };
}

async function reset(): Promise<void> {
  // Users cascade to inspirations, cycles, days and planned rows; the
  // exercises stay behind because `created_by` is set null rather than
  // cascaded, so they are named explicitly.
  await db.delete(users);
  await db.delete(exercises).where(inArray(exercises.slug, [...EXERCISE_SLUGS]));
}

beforeEach(async () => {
  await reset();

  userId = uuidv7();
  otherUserId = uuidv7();
  await db.insert(users).values([
    { id: userId, username: "inspiration-repository-1", displayName: "Inbox Owner" },
    {
      id: otherUserId,
      username: "inspiration-repository-2",
      displayName: "Someone Else",
    },
  ]);

  squatId = await seedExercise(EXERCISE_SLUGS[0], "Air Squat Variation");
  dragId = await seedExercise(EXERCISE_SLUGS[1], "Sled Drag");
});

afterAll(async () => {
  await reset();
  await pool.end();
});

describe("claimNextPending", () => {
  it("ignores an entry with no file, then claims it once the bytes arrive", async () => {
    const now = new Date("2026-09-08T12:00:00Z");
    const inspirationId = await createInspiration(db, {
      userId,
      title: "Waiting for a file",
    });

    // Nothing to analyse yet: a pending entry without media is waiting for an
    // upload, not for a worker.
    expect(await claimNextPending(userId, now)).toBeNull();

    await attachMedia(db, {
      inspirationId,
      kind: "image",
      storagePath: `inspirations/${inspirationId}/0123456789abcdef.png`,
      mime: "image/png",
      sizeBytes: 512,
      durationSeconds: null,
      width: 200,
      height: 200,
      source: "upload",
    });

    const claimed = await claimNextPending(userId, now);

    expect(claimed?.id).toBe(inspirationId);
    expect(claimed?.status).toBe("processing");
  });

  it("hands the same entry to only one caller", async () => {
    const now = new Date("2026-09-08T12:00:00Z");
    const { inspirationId } = await seedEntryWithMedia(userId);

    expect((await claimNextPending(userId, now))?.id).toBe(inspirationId);
    // The second drain finds the row already `processing` and inside the
    // reclaim window, so there is no work — not a second analysis of one clip.
    expect(await claimNextPending(userId, now)).toBeNull();
  });

  it("leaves an entry that is still waiting for an upload alone", async () => {
    const now = new Date("2026-09-08T12:00:00Z");
    const { inspirationId } = await seedEntryWithMedia(userId, { needsUpload: true });

    expect(await claimNextPending(userId, now)).toBeNull();

    await clearNeedsUpload(db, inspirationId);

    expect((await claimNextPending(userId, now))?.id).toBe(inspirationId);
  });

  it("reclaims a claim that has been held for ten minutes", async () => {
    const claimedAt = new Date("2026-09-08T12:00:00Z");
    const { inspirationId } = await seedEntryWithMedia(userId);

    await claimNextPending(userId, claimedAt);

    const nineMinutes = new Date(claimedAt.getTime() + 9 * 60_000);
    const elevenMinutes = new Date(claimedAt.getTime() + 11 * 60_000);

    // Still plausibly mid-analysis: a video takes minutes, and taking it back
    // early would mean two model calls for one clip.
    expect(await claimNextPending(userId, nineMinutes)).toBeNull();
    // Long enough that the holder is gone — a killed container leaves no other
    // trace, so nothing else would ever look at this row.
    expect((await claimNextPending(userId, elevenMinutes))?.id).toBe(inspirationId);
  });

  it("claims the oldest entry first and never another user's", async () => {
    const now = new Date("2026-09-08T12:00:00Z");
    const first = await seedEntryWithMedia(userId, { title: "First" });
    await seedEntryWithMedia(userId, { title: "Second" });
    await seedEntryWithMedia(otherUserId, { title: "Not yours" });

    expect((await claimNextPending(userId, now))?.id).toBe(first.inspirationId);
  });
});

describe("candidates and the entry roll-up", () => {
  it("stores candidates in order with their segment and matching", async () => {
    const { inspirationId, mediaId } = await seedEntryWithMedia(userId);

    const segments = await insertSegments(db, [
      { inspirationMediaId: mediaId, startSeconds: 1.5, endSeconds: 8.25 },
    ]);

    const inserted = await insertCandidates(db, [
      {
        inspirationId,
        segmentId: idAt(segments, 0),
        proposedName: "Air Squat Variation",
        movementPatternRaw: "squat",
        primaryMusclesRaw: ["quads"],
        secondaryMusclesRaw: ["glutes"],
        equipmentRaw: ["body weight"],
        benefits: ["Knee-friendly leg work"],
        suggestedRepMin: 10,
        suggestedRepMax: 15,
        confidence: 0.9,
        position: 0,
      },
      {
        inspirationId,
        proposedName: "Sled Drag",
        confidence: 0.4,
        position: 1,
      },
    ]);

    await updateCandidateMatching(db, idAt(inserted, 0), {
      normalized: NORMALIZED,
      matchResults: matchResultsFor(squatId),
    });

    const detail = await findInspiration(userId, inspirationId);

    expect(detail?.media?.durationSeconds).toBe(18);
    expect(detail?.candidates.map((row) => row.id)).toEqual([
      idAt(inserted, 0),
      idAt(inserted, 1),
    ]);

    const [first, second] = detail?.candidates ?? [];
    expect(first?.segment).toEqual({ startSeconds: 1.5, endSeconds: 8.25 });
    expect(first?.confidence).toBe(0.9);
    expect(first?.primaryMusclesRaw).toEqual(["quads"]);
    expect(first?.benefits).toEqual(["Knee-friendly leg work"]);
    expect(first?.normalized).toEqual(NORMALIZED);
    expect(first?.matchResults?.ranked[0]?.exerciseId).toBe(squatId);
    // A candidate nobody analysed carries no model run and no segment, which is
    // exactly the shape the AI-off path writes.
    expect(second?.aiRunId).toBeNull();
    expect(second?.segment).toBeNull();
    expect(second?.matchResults).toBeNull();
  });

  it("reads a stored envelope it cannot parse as no matches at all", async () => {
    const { inspirationId } = await seedEntryWithMedia(userId);
    const inserted = await insertCandidates(db, [
      {
        inspirationId,
        proposedName: "Air Squat Variation",
        confidence: 1,
        position: 0,
      },
    ]);

    // What a review written by another build looks like from here. Written as
    // SQL because the point is a value the column's type forbids.
    await db.execute(sql`
      update exercise_candidates
      set match_results = '{"schemaVersion": 7, "rungs": "who knows"}'::jsonb,
        normalized = '"not an object"'::jsonb
      where id = ${idAt(inserted, 0)}
    `);

    const detail = await findInspiration(userId, inspirationId);

    expect(detail?.candidates[0]?.matchResults).toBeNull();
    expect(detail?.candidates[0]?.normalized).toBeNull();
    // The candidate is still decidable, which is the whole point of not throwing.
    expect(detail?.candidates[0]?.proposedName).toBe("Air Squat Variation");
  });

  it("stays in needs_review while any candidate is undecided", async () => {
    const { inspirationId } = await seedEntryWithMedia(userId);
    const inserted = await insertCandidates(db, [
      {
        inspirationId,
        proposedName: "Air Squat Variation",
        confidence: 1,
        position: 0,
      },
      { inspirationId, proposedName: "Sled Drag", confidence: 1, position: 1 },
    ]);

    await decideCandidate(db, idAt(inserted, 0), {
      status: "rejected",
      decidedAt: new Date("2026-09-08T12:00:00Z"),
    });

    expect(await rollUpInspirationStatus(db, inspirationId)).toBe("needs_review");
  });

  it("settles at rejected only when every candidate was turned down", async () => {
    const { inspirationId } = await seedEntryWithMedia(userId);
    const ids = await insertCandidates(db, [
      {
        inspirationId,
        proposedName: "Air Squat Variation",
        confidence: 1,
        position: 0,
      },
      { inspirationId, proposedName: "Sled Drag", confidence: 1, position: 1 },
    ]);

    for (const id of ids) {
      await decideCandidate(db, id, {
        status: "rejected",
        decidedAt: new Date("2026-09-08T12:00:00Z"),
      });
    }

    expect(await rollUpInspirationStatus(db, inspirationId)).toBe("rejected");
  });

  it("is approved as soon as one candidate reached the library", async () => {
    const { inspirationId } = await seedEntryWithMedia(userId);
    const inserted = await insertCandidates(db, [
      {
        inspirationId,
        proposedName: "Air Squat Variation",
        confidence: 1,
        position: 0,
      },
      { inspirationId, proposedName: "Sled Drag", confidence: 1, position: 1 },
    ]);

    await decideCandidate(db, idAt(inserted, 0), {
      status: "rejected",
      decidedAt: new Date("2026-09-08T12:00:00Z"),
    });
    await decideCandidate(db, idAt(inserted, 1), {
      status: "linked",
      resolvedExerciseId: squatId,
      decidedAt: new Date("2026-09-08T12:05:00Z"),
    });

    expect(await rollUpInspirationStatus(db, inspirationId)).toBe("approved");

    const detail = await findInspiration(userId, inspirationId);
    expect(detail?.status).toBe("approved");
    expect(detail?.candidates[1]?.resolvedExerciseId).toBe(squatId);
  });

  it("clears a failure reason when the entry moves off failed", async () => {
    const { inspirationId } = await seedEntryWithMedia(userId);

    await setInspirationStatus(db, inspirationId, "failed", {
      failureReason: "ffmpeg_unavailable",
    });
    expect((await findInspiration(userId, inspirationId))?.failureReason).toBe(
      "ffmpeg_unavailable",
    );

    await setInspirationStatus(db, inspirationId, "needs_review");

    // An entry that recovered must stop explaining a failure it no longer has.
    expect((await findInspiration(userId, inspirationId))?.failureReason).toBeNull();
  });
});

describe("reads scoped to their owner", () => {
  it("lists entries newest first with the counts the status chip needs", async () => {
    const older = await seedEntryWithMedia(userId, { title: "Older" });
    const newer = await seedEntryWithMedia(userId, { title: "Newer" });
    await seedEntryWithMedia(otherUserId, { title: "Not yours" });

    await insertCandidates(db, [
      {
        inspirationId: newer.inspirationId,
        proposedName: "One",
        confidence: 1,
        position: 0,
      },
      {
        inspirationId: newer.inspirationId,
        proposedName: "Two",
        confidence: 1,
        position: 1,
      },
    ]);
    const inserted = await insertCandidates(db, [
      {
        inspirationId: older.inspirationId,
        proposedName: "Three",
        confidence: 1,
        position: 0,
      },
    ]);
    await decideCandidate(db, idAt(inserted, 0), {
      status: "linked",
      resolvedExerciseId: squatId,
      decidedAt: new Date("2026-09-08T12:00:00Z"),
    });

    const list = await listInspirations(userId);

    expect(list.map((entry) => entry.title)).toEqual(["Newer", "Older"]);
    expect(list[0]).toMatchObject({ candidateCount: 2, pendingReviewCount: 2 });
    expect(list[1]).toMatchObject({ candidateCount: 1, pendingReviewCount: 0 });
    expect(list[0]?.media?.mime).toBe("video/mp4");
  });

  it("refuses another user's entry and candidate", async () => {
    const { inspirationId } = await seedEntryWithMedia(userId);
    const inserted = await insertCandidates(db, [
      {
        inspirationId,
        proposedName: "Air Squat Variation",
        confidence: 1,
        position: 0,
      },
    ]);

    expect(await findInspiration(otherUserId, inspirationId)).toBeNull();
    expect(await findCandidate(otherUserId, idAt(inserted, 0))).toBeNull();

    const mine = await findCandidate(userId, idAt(inserted, 0));
    // The entry travels with the candidate because a create-new decision needs
    // its title and URL to write the provenance row.
    expect(mine?.inspiration).toMatchObject({
      id: inspirationId,
      userId,
      sourceUrl: "https://example.test/clip.mp4",
    });
  });

  it("names the owner of an entry for the media route", async () => {
    const { inspirationId } = await seedEntryWithMedia(userId);

    expect(await findInspirationOwner(inspirationId)).toBe(userId);
    expect(await findInspirationOwner(uuidv7())).toBeNull();
  });

  it("deletes only the owner's entry, and its candidates with it", async () => {
    const { inspirationId } = await seedEntryWithMedia(userId);
    await insertCandidates(db, [
      {
        inspirationId,
        proposedName: "Air Squat Variation",
        confidence: 1,
        position: 0,
      },
    ]);

    expect(await deleteInspiration(db, otherUserId, inspirationId)).toBe(false);
    expect(await deleteInspiration(db, userId, inspirationId)).toBe(true);

    expect(await findInspiration(userId, inspirationId)).toBeNull();
    const orphans = await db
      .select({ id: exerciseCandidates.id })
      .from(exerciseCandidates)
      .where(eq(exerciseCandidates.inspirationId, inspirationId));
    expect(orphans).toHaveLength(0);
  });
});

describe("listApprovedInspirationExercises", () => {
  /** Approves one candidate onto `exerciseId` and returns nothing else. */
  async function approve(
    exerciseId: string,
    decidedAt: Date,
    reps: { min: number | null; max: number | null },
  ): Promise<void> {
    const { inspirationId } = await seedEntryWithMedia(userId);
    const inserted = await insertCandidates(db, [
      {
        inspirationId,
        proposedName: "Air Squat Variation",
        suggestedRepMin: reps.min,
        suggestedRepMax: reps.max,
        confidence: 1,
        position: 0,
      },
    ]);

    await decideCandidate(db, idAt(inserted, 0), {
      status: "linked",
      resolvedExerciseId: exerciseId,
      decidedAt,
    });
    await rollUpInspirationStatus(db, inspirationId);
  }

  it("offers an approved exercise with the suggestion that came with it", async () => {
    await approve(squatId, new Date("2026-09-08T12:00:00Z"), { min: 10, max: 15 });

    const offers = await listApprovedInspirationExercises(userId);

    expect(offers).toHaveLength(1);
    expect(offers[0]).toMatchObject({
      exerciseId: squatId,
      name: "Air Squat Variation",
      suggestedRepMin: 10,
      suggestedRepMax: 15,
    });
  });

  it("offers nothing for a rejected candidate or another user", async () => {
    const { inspirationId } = await seedEntryWithMedia(userId);
    const inserted = await insertCandidates(db, [
      {
        inspirationId,
        proposedName: "Air Squat Variation",
        confidence: 1,
        position: 0,
      },
    ]);
    await decideCandidate(db, idAt(inserted, 0), {
      status: "rejected",
      decidedAt: new Date("2026-09-08T12:00:00Z"),
    });

    expect(await listApprovedInspirationExercises(userId)).toEqual([]);

    await approve(squatId, new Date("2026-09-08T12:00:00Z"), { min: null, max: null });
    expect(await listApprovedInspirationExercises(otherUserId)).toEqual([]);
  });

  it("stops offering an exercise once a cycle starting after the approval plans it", async () => {
    await approve(squatId, new Date("2026-09-08T12:00:00Z"), { min: 8, max: 12 });
    await approve(dragId, new Date("2026-09-08T12:00:00Z"), { min: 8, max: 12 });

    // The point of the offer is that the exercise has not made it into a cycle
    // yet; once the planner has used it, it is an ordinary library exercise.
    await seedPlannedCycle(userId, squatId, "2026-09-14");

    expect(
      (await listApprovedInspirationExercises(userId)).map((offer) => offer.exerciseId),
    ).toEqual([dragId]);
  });

  it("keeps offering an exercise that was only planned before it was approved", async () => {
    await seedPlannedCycle(userId, squatId, "2026-08-24");
    await approve(squatId, new Date("2026-09-08T12:00:00Z"), { min: 8, max: 12 });

    expect(
      (await listApprovedInspirationExercises(userId)).map((offer) => offer.exerciseId),
    ).toEqual([squatId]);
  });

  it("ignores another user's cycle when deciding that", async () => {
    await approve(squatId, new Date("2026-09-08T12:00:00Z"), { min: 8, max: 12 });
    await seedPlannedCycle(otherUserId, squatId, "2026-09-14");

    expect(
      (await listApprovedInspirationExercises(userId)).map((offer) => offer.exerciseId),
    ).toEqual([squatId]);
  });

  it("returns one row per exercise, carrying the newest approval's suggestion", async () => {
    await approve(squatId, new Date("2026-09-01T12:00:00Z"), { min: 6, max: 8 });
    await approve(squatId, new Date("2026-09-08T12:00:00Z"), { min: 12, max: 20 });

    const offers = await listApprovedInspirationExercises(userId);

    // The same exercise can be linked from two clips; the review must offer it
    // once, with the reps the person most recently agreed to.
    expect(offers).toHaveLength(1);
    expect(offers[0]).toMatchObject({ suggestedRepMin: 12, suggestedRepMax: 20 });
  });
});
