import "server-only";
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  notExists,
  or,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { uuidv7 } from "uuidv7";

import {
  matchResultsSchema,
  normalizedCandidateSchema,
  type CandidateStatus,
  type InspirationFailureReason,
  type InspirationMediaKind,
  type InspirationResolver,
  type InspirationStatus,
  type MatchResults,
  type NormalizedCandidate,
} from "@/lib/inspiration/contract";
import { db, type TransactionRunner } from "@/server/db/client";
import {
  exerciseCandidates,
  exercises,
  inspirationMedia,
  inspirationSegments,
  inspirations,
  plannedExercises,
  trainingCycles,
  workoutDays,
} from "@/server/db/schema";
import { visibleExercisesFor } from "@/server/repositories/exercises";

/**
 * Reads and writes of the inspiration inbox (DATA_MODEL.md "Domain:
 * inspiration", docs/INSPIRATION_PIPELINE.md).
 *
 * Two properties of this module carry weight beyond the SQL.
 *
 * The first is that a jsonb column is never trusted. `normalized` and
 * `match_results` were written by whatever build was deployed at the time, and
 * an envelope this build cannot parse must not take the review screen down —
 * every read parses through the contract's schemas and hands back `null` when
 * the parse fails, because a candidate with no stored matches is a candidate the
 * user can still decide about, and a thrown error is a screen they cannot open.
 *
 * The second is that claiming work is a single statement. Draining runs inside
 * a request, and two tabs pressing the button at once must not analyse the same
 * clip twice: `FOR UPDATE SKIP LOCKED` inside the claim's own UPDATE makes the
 * second caller skip the row the first is holding rather than block on it.
 */

/** No contract tuple for this one: how the bytes arrived is a storage fact. */
export type InspirationMediaSource =
  (typeof inspirationMedia.source.enumValues)[number];

/** The statuses that mean a person approved the candidate into the library. */
const APPROVED_CANDIDATE_STATUSES = [
  "linked",
  "created_new",
  "created_variant",
] as const satisfies readonly CandidateStatus[];

/**
 * How long a `processing` row may sit before another drain may take it back.
 *
 * A drain that dies mid-analysis — a killed container, a request the proxy gave
 * up on — leaves its row claimed forever, and nothing else would ever look at
 * it. Ten minutes is comfortably longer than the slowest analysis budget and
 * short enough that the user's next visit to the inbox retries by itself.
 */
export const PROCESSING_RECLAIM_MINUTES = 10;

export type InspirationMediaRecord = {
  id: string;
  kind: InspirationMediaKind;
  /** Relative to `MEDIA_STORAGE_PATH`. */
  storagePath: string;
  mime: string;
  sizeBytes: number;
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
  source: InspirationMediaSource;
};

export type InspirationRecord = {
  id: string;
  userId: string;
  status: InspirationStatus;
  sourceUrl: string | null;
  title: string | null;
  notes: string | null;
  resolver: InspirationResolver | null;
  needsUpload: boolean;
  failureReason: InspirationFailureReason | null;
  createdAt: Date;
  updatedAt: Date;
};

export type InspirationWithMedia = InspirationRecord & {
  media: InspirationMediaRecord | null;
};

export type InspirationListEntry = InspirationWithMedia & {
  candidateCount: number;
  pendingReviewCount: number;
};

export type CandidateRecord = {
  id: string;
  inspirationId: string;
  position: number;
  status: CandidateStatus;
  proposedName: string;
  movementPatternRaw: string | null;
  primaryMusclesRaw: string[];
  secondaryMusclesRaw: string[];
  equipmentRaw: string[];
  benefits: string[];
  suggestedRepMin: number | null;
  suggestedRepMax: number | null;
  confidence: number;
  /** Null when no model call stands behind the row — the user named it. */
  aiRunId: string | null;
  segmentId: string | null;
  segment: { startSeconds: number; endSeconds: number } | null;
  normalized: NormalizedCandidate | null;
  matchResults: MatchResults | null;
  resolvedExerciseId: string | null;
  decidedAt: Date | null;
};

export type InspirationWithCandidates = InspirationWithMedia & {
  candidates: CandidateRecord[];
};

export type CandidateWithInspiration = CandidateRecord & {
  inspiration: {
    id: string;
    userId: string;
    status: InspirationStatus;
    title: string | null;
    sourceUrl: string | null;
  };
};

/** One approved exercise the next cycle's review may offer. */
export type ApprovedInspirationExercise = {
  exerciseId: string;
  name: string;
  suggestedRepMin: number | null;
  suggestedRepMax: number | null;
  decidedAt: Date;
};

/**
 * A jsonb string array as the column holds it.
 *
 * Filtered rather than parsed-or-null: a raw muscle list is display copy beside
 * the candidate, so dropping one unreadable entry costs the user nothing while
 * refusing the whole row would cost them the decision.
 */
function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];
}

/** `numeric` arrives as text; null stays null. */
function toNumber(value: string | null): number | null {
  return value === null ? null : Number(value);
}

function parseNormalized(value: unknown): NormalizedCandidate | null {
  if (value === null || value === undefined) return null;

  const parsed = normalizedCandidateSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function parseMatchResults(value: unknown): MatchResults | null {
  if (value === null || value === undefined) return null;

  const parsed = matchResultsSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export type CreateInspirationInput = {
  userId: string;
  sourceUrl?: string | null;
  title?: string | null;
  notes?: string | null;
  resolver?: InspirationResolver | null;
  /** The link resolved to a page, so the entry waits for the file. */
  needsUpload?: boolean;
};

export async function createInspiration(
  tx: TransactionRunner,
  input: CreateInspirationInput,
): Promise<string> {
  const id = uuidv7();

  await tx.insert(inspirations).values({
    id,
    userId: input.userId,
    sourceUrl: input.sourceUrl ?? null,
    title: input.title ?? null,
    notes: input.notes ?? null,
    resolver: input.resolver ?? null,
    needsUpload: input.needsUpload ?? false,
    status: "pending",
  });

  return id;
}

export type AttachMediaInput = {
  inspirationId: string;
  kind: InspirationMediaKind;
  storagePath: string;
  mime: string;
  sizeBytes: number;
  durationSeconds?: number | null;
  width?: number | null;
  height?: number | null;
  source: InspirationMediaSource;
};

/**
 * Store the file's row, replacing whatever was there.
 *
 * Delete-then-insert rather than an upsert on the unique key: a replacement is
 * a different clip, so the segments cut from the old one are wrong and the
 * cascade is what removes them. Candidates survive with `segment_id` set to
 * null, which is the honest state — the proposal was made, the timestamps it
 * pointed at no longer exist.
 */
export async function attachMedia(
  tx: TransactionRunner,
  input: AttachMediaInput,
): Promise<string> {
  const id = uuidv7();

  await tx
    .delete(inspirationMedia)
    .where(eq(inspirationMedia.inspirationId, input.inspirationId));

  await tx.insert(inspirationMedia).values({
    id,
    inspirationId: input.inspirationId,
    kind: input.kind,
    storagePath: input.storagePath,
    mime: input.mime,
    sizeBytes: input.sizeBytes,
    durationSeconds: input.durationSeconds ?? null,
    width: input.width ?? null,
    height: input.height ?? null,
    source: input.source,
  });

  return id;
}

/**
 * Move an entry to a status.
 *
 * `failure_reason` is written on every call, not only when one is given, so an
 * entry that leaves `failed` cannot keep explaining a failure it recovered
 * from.
 */
export async function setInspirationStatus(
  tx: TransactionRunner,
  id: string,
  status: InspirationStatus,
  options: { failureReason?: InspirationFailureReason | null } = {},
): Promise<void> {
  await tx
    .update(inspirations)
    .set({ status, failureReason: options.failureReason ?? null })
    .where(eq(inspirations.id, id));
}

/**
 * Rename an entry, or give it notes.
 *
 * Only the fields the caller names: attaching a file to an entry a resolver
 * created carries the title the person typed on the upload form, and a blank
 * field there must not erase the one the resolver already found.
 */
export async function updateInspirationDetails(
  tx: TransactionRunner,
  id: string,
  input: { title?: string | null; notes?: string | null },
): Promise<void> {
  const changes = {
    ...(input.title == null ? {} : { title: input.title }),
    ...(input.notes == null ? {} : { notes: input.notes }),
  };

  if (Object.keys(changes).length === 0) return;

  await tx.update(inspirations).set(changes).where(eq(inspirations.id, id));
}

/**
 * Lock the user's entry and say whether an analysis holds it.
 *
 * `null` is "not this user's". The lock is what keeps a drain from claiming the
 * entry between the check and the writes that follow: the claim skips a locked
 * row, so a file arriving now either lands before the claim or is refused.
 */
export async function lockInspirationStatus(
  tx: TransactionRunner,
  userId: string,
  id: string,
): Promise<InspirationStatus | null> {
  const [row] = await tx
    .select({ status: inspirations.status })
    .from(inspirations)
    .where(and(eq(inspirations.id, id), eq(inspirations.userId, userId)))
    .for("update")
    .limit(1);

  return row?.status ?? null;
}

/** Clear the upload prompt once the bytes have arrived. */
export async function clearNeedsUpload(
  tx: TransactionRunner,
  id: string,
): Promise<void> {
  await tx
    .update(inspirations)
    .set({ needsUpload: false })
    .where(eq(inspirations.id, id));
}

/**
 * Take the next entry to analyse and mark it `processing`, or return null.
 *
 * One statement, because the decision and the claim have to be the same event.
 * The inner select locks exactly the row it returns and skips any row another
 * drain already holds, so two concurrent drains take two different entries
 * instead of both taking the oldest one — and neither waits on the other, which
 * matters when the holder is mid-analysis and will keep the lock for a minute.
 *
 * A `pending` entry with no media is not work: it is waiting for an upload, and
 * so is anything flagged `needs_upload`. A `processing` entry older than the
 * reclaim window is work again — see `PROCESSING_RECLAIM_MINUTES`.
 */
export async function claimNextPending(
  userId: string,
  now: Date,
): Promise<InspirationRecord | null> {
  const claimed = await db.execute<{
    id: string;
    user_id: string;
    status: InspirationStatus;
    source_url: string | null;
    title: string | null;
    notes: string | null;
    resolver: InspirationResolver | null;
    needs_upload: boolean;
    failure_reason: InspirationFailureReason | null;
    created_at: Date;
    updated_at: Date;
  }>(sql`
    update inspirations
    set status = 'processing', updated_at = ${now}
    where id = (
      select i.id
      from inspirations i
      where i.user_id = ${userId}
        and (
          (
            i.status = 'pending'
            and i.needs_upload = false
            and exists (
              select 1 from inspiration_media m where m.inspiration_id = i.id
            )
          )
          or (
            i.status = 'processing'
            and i.updated_at < ${now}::timestamptz
                - ${`${String(PROCESSING_RECLAIM_MINUTES)} minutes`}::interval
          )
        )
      order by i.created_at
      limit 1
      for update skip locked
    )
    returning id, user_id, status, source_url, title, notes, resolver,
      needs_upload, failure_reason, created_at, updated_at
  `);

  const row = claimed.rows[0];
  if (!row) return null;

  return {
    id: row.id,
    userId: row.user_id,
    status: row.status,
    sourceUrl: row.source_url,
    title: row.title,
    notes: row.notes,
    resolver: row.resolver,
    needsUpload: row.needs_upload,
    failureReason: row.failure_reason,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
  };
}

export type InsertCandidateInput = {
  inspirationId: string;
  segmentId?: string | null;
  /** Null for a candidate a person named themselves. */
  aiRunId?: string | null;
  proposedName: string;
  movementPatternRaw?: string | null;
  primaryMusclesRaw?: string[];
  secondaryMusclesRaw?: string[];
  equipmentRaw?: string[];
  benefits?: string[];
  suggestedRepMin?: number | null;
  suggestedRepMax?: number | null;
  confidence: number;
  position: number;
};

/** Ids in the order the rows were given, so callers can match them up. */
export async function insertCandidates(
  tx: TransactionRunner,
  rows: InsertCandidateInput[],
): Promise<string[]> {
  if (rows.length === 0) return [];

  const values = rows.map((row) => ({
    id: uuidv7(),
    inspirationId: row.inspirationId,
    segmentId: row.segmentId ?? null,
    aiRunId: row.aiRunId ?? null,
    proposedName: row.proposedName,
    movementPatternRaw: row.movementPatternRaw ?? null,
    primaryMusclesRaw: row.primaryMusclesRaw ?? [],
    secondaryMusclesRaw: row.secondaryMusclesRaw ?? [],
    equipmentRaw: row.equipmentRaw ?? [],
    benefits: row.benefits ?? [],
    suggestedRepMin: row.suggestedRepMin ?? null,
    suggestedRepMax: row.suggestedRepMax ?? null,
    // `numeric` is given as text so the value stored is exactly the value
    // reported, without a float round-trip in between.
    confidence: row.confidence.toFixed(2),
    position: row.position,
  }));

  await tx.insert(exerciseCandidates).values(values);

  return values.map((value) => value.id);
}

export type InsertSegmentInput = {
  inspirationMediaId: string;
  startSeconds: number;
  endSeconds: number;
  aiRunId?: string | null;
};

export async function insertSegments(
  tx: TransactionRunner,
  rows: InsertSegmentInput[],
): Promise<string[]> {
  if (rows.length === 0) return [];

  const values = rows.map((row) => ({
    id: uuidv7(),
    inspirationMediaId: row.inspirationMediaId,
    startSeconds: row.startSeconds.toFixed(2),
    endSeconds: row.endSeconds.toFixed(2),
    aiRunId: row.aiRunId ?? null,
  }));

  await tx.insert(inspirationSegments).values(values);

  return values.map((value) => value.id);
}

/** What the matching ladder found, stored for the review screen to explain. */
export async function updateCandidateMatching(
  tx: TransactionRunner,
  candidateId: string,
  input: { normalized: NormalizedCandidate | null; matchResults: MatchResults | null },
): Promise<void> {
  await tx
    .update(exerciseCandidates)
    .set({ normalized: input.normalized, matchResults: input.matchResults })
    .where(eq(exerciseCandidates.id, candidateId));
}

/**
 * The candidate's status, read under a row lock.
 *
 * A second decision on the same candidate waits here until the first commits and
 * then sees it decided, instead of racing it into a duplicate library row.
 */
export async function lockCandidateStatus(
  tx: TransactionRunner,
  candidateId: string,
): Promise<CandidateStatus | null> {
  const [row] = await tx
    .select({ status: exerciseCandidates.status })
    .from(exerciseCandidates)
    .where(eq(exerciseCandidates.id, candidateId))
    .for("update")
    .limit(1);

  return row?.status ?? null;
}

/**
 * Record the person's decision about one candidate.
 *
 * `resolved_exercise_id` is set here and nowhere else: it is the field that
 * says a candidate became a real exercise, and only a human click may write it
 * (docs/INSPIRATION_PIPELINE.md — the ladder never auto-resolves).
 *
 * The statement is guarded on the candidate still waiting, and answers whether
 * it changed a row. A decision read earlier as pending may have been taken by a
 * second tab since, and an unguarded write would overwrite that decision and
 * orphan the exercise it created; a caller that gets `false` aborts its commit.
 */
export async function decideCandidate(
  tx: TransactionRunner,
  candidateId: string,
  decision: {
    status: CandidateStatus;
    resolvedExerciseId?: string | null;
    decidedAt: Date;
  },
): Promise<boolean> {
  const changed = await tx
    .update(exerciseCandidates)
    .set({
      status: decision.status,
      resolvedExerciseId: decision.resolvedExerciseId ?? null,
      decidedAt: decision.decidedAt,
    })
    .where(
      and(
        eq(exerciseCandidates.id, candidateId),
        eq(exerciseCandidates.status, "pending_review"),
      ),
    )
    .returning({ id: exerciseCandidates.id });

  return changed.length === 1;
}

/**
 * Recompute the entry's status from its candidates' and store it.
 *
 * Derived rather than set by whoever made the last decision: an entry with
 * three candidates can be half-decided, and the entry-level status has to
 * describe all of them. Approved as soon as one candidate reached the library,
 * rejected only when every candidate was turned down, and otherwise back to
 * needs_review — including the no-candidate case, which is an entry still
 * waiting for the person to name what they saw.
 */
export async function rollUpInspirationStatus(
  tx: TransactionRunner,
  inspirationId: string,
): Promise<InspirationStatus> {
  const rows = await tx
    .select({ status: exerciseCandidates.status })
    .from(exerciseCandidates)
    .where(eq(exerciseCandidates.inspirationId, inspirationId));

  const statuses = rows.map((row) => row.status);
  const approved = statuses.some((status) =>
    (APPROVED_CANDIDATE_STATUSES as readonly CandidateStatus[]).includes(status),
  );

  const status: InspirationStatus = approved
    ? "approved"
    : statuses.length > 0 && statuses.every((value) => value === "rejected")
      ? "rejected"
      : "needs_review";

  await tx
    .update(inspirations)
    .set({ status, failureReason: null })
    .where(eq(inspirations.id, inspirationId));

  return status;
}

const inspirationColumns = {
  id: inspirations.id,
  userId: inspirations.userId,
  status: inspirations.status,
  sourceUrl: inspirations.sourceUrl,
  title: inspirations.title,
  notes: inspirations.notes,
  resolver: inspirations.resolver,
  needsUpload: inspirations.needsUpload,
  failureReason: inspirations.failureReason,
  createdAt: inspirations.createdAt,
  updatedAt: inspirations.updatedAt,
};

const mediaColumns = {
  mediaId: inspirationMedia.id,
  mediaKind: inspirationMedia.kind,
  mediaStoragePath: inspirationMedia.storagePath,
  mediaMime: inspirationMedia.mime,
  mediaSizeBytes: inspirationMedia.sizeBytes,
  mediaDurationSeconds: inspirationMedia.durationSeconds,
  mediaWidth: inspirationMedia.width,
  mediaHeight: inspirationMedia.height,
  mediaSource: inspirationMedia.source,
};

type MediaJoinRow = {
  mediaId: string | null;
  mediaKind: InspirationMediaKind | null;
  mediaStoragePath: string | null;
  mediaMime: string | null;
  mediaSizeBytes: number | null;
  mediaDurationSeconds: number | null;
  mediaWidth: number | null;
  mediaHeight: number | null;
  mediaSource: InspirationMediaSource | null;
};

function toMedia(row: MediaJoinRow): InspirationMediaRecord | null {
  if (
    row.mediaId === null ||
    row.mediaKind === null ||
    row.mediaStoragePath === null ||
    row.mediaMime === null ||
    row.mediaSizeBytes === null ||
    row.mediaSource === null
  ) {
    return null;
  }

  return {
    id: row.mediaId,
    kind: row.mediaKind,
    storagePath: row.mediaStoragePath,
    mime: row.mediaMime,
    sizeBytes: row.mediaSizeBytes,
    durationSeconds: row.mediaDurationSeconds,
    width: row.mediaWidth,
    height: row.mediaHeight,
    source: row.mediaSource,
  };
}

/** The inbox list, newest first, with the counts the status chip needs. */
export async function listInspirations(
  userId: string,
): Promise<InspirationListEntry[]> {
  const rows = await db
    .select({ ...inspirationColumns, ...mediaColumns })
    .from(inspirations)
    // One media row per entry is a unique constraint, so this join cannot fan
    // the list out.
    .leftJoin(inspirationMedia, eq(inspirationMedia.inspirationId, inspirations.id))
    .where(eq(inspirations.userId, userId))
    .orderBy(desc(inspirations.createdAt), desc(inspirations.id));

  if (rows.length === 0) return [];

  const counts = await db
    .select({
      inspirationId: exerciseCandidates.inspirationId,
      total: count(),
      pendingReview: sql<number>`count(*) filter (
        where ${exerciseCandidates.status} = 'pending_review'
      )`.mapWith(Number),
    })
    .from(exerciseCandidates)
    .where(
      inArray(
        exerciseCandidates.inspirationId,
        rows.map((row) => row.id),
      ),
    )
    .groupBy(exerciseCandidates.inspirationId);

  const byInspiration = new Map(counts.map((row) => [row.inspirationId, row]));

  return rows.map((row) => {
    const tally = byInspiration.get(row.id);

    return {
      id: row.id,
      userId: row.userId,
      status: row.status,
      sourceUrl: row.sourceUrl,
      title: row.title,
      notes: row.notes,
      resolver: row.resolver,
      needsUpload: row.needsUpload,
      failureReason: row.failureReason,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      media: toMedia(row),
      candidateCount: Number(tally?.total ?? 0),
      pendingReviewCount: Number(tally?.pendingReview ?? 0),
    };
  });
}

/** One entry with its candidates, or null when it is not this user's. */
export async function findInspiration(
  userId: string,
  id: string,
): Promise<InspirationWithCandidates | null> {
  const [row] = await db
    .select({ ...inspirationColumns, ...mediaColumns })
    .from(inspirations)
    .leftJoin(inspirationMedia, eq(inspirationMedia.inspirationId, inspirations.id))
    .where(and(eq(inspirations.id, id), eq(inspirations.userId, userId)))
    .limit(1);

  if (!row) return null;

  return {
    id: row.id,
    userId: row.userId,
    status: row.status,
    sourceUrl: row.sourceUrl,
    title: row.title,
    notes: row.notes,
    resolver: row.resolver,
    needsUpload: row.needsUpload,
    failureReason: row.failureReason,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    media: toMedia(row),
    candidates: await listCandidates(id),
  };
}

const candidateColumns = {
  id: exerciseCandidates.id,
  inspirationId: exerciseCandidates.inspirationId,
  position: exerciseCandidates.position,
  status: exerciseCandidates.status,
  proposedName: exerciseCandidates.proposedName,
  movementPatternRaw: exerciseCandidates.movementPatternRaw,
  primaryMusclesRaw: exerciseCandidates.primaryMusclesRaw,
  secondaryMusclesRaw: exerciseCandidates.secondaryMusclesRaw,
  equipmentRaw: exerciseCandidates.equipmentRaw,
  benefits: exerciseCandidates.benefits,
  suggestedRepMin: exerciseCandidates.suggestedRepMin,
  suggestedRepMax: exerciseCandidates.suggestedRepMax,
  confidence: exerciseCandidates.confidence,
  aiRunId: exerciseCandidates.aiRunId,
  segmentId: exerciseCandidates.segmentId,
  normalized: exerciseCandidates.normalized,
  matchResults: exerciseCandidates.matchResults,
  resolvedExerciseId: exerciseCandidates.resolvedExerciseId,
  decidedAt: exerciseCandidates.decidedAt,
  segmentStartSeconds: inspirationSegments.startSeconds,
  segmentEndSeconds: inspirationSegments.endSeconds,
};

type CandidateJoinRow = {
  id: string;
  inspirationId: string;
  position: number;
  status: CandidateStatus;
  proposedName: string;
  movementPatternRaw: string | null;
  primaryMusclesRaw: unknown;
  secondaryMusclesRaw: unknown;
  equipmentRaw: unknown;
  benefits: unknown;
  suggestedRepMin: number | null;
  suggestedRepMax: number | null;
  confidence: string;
  aiRunId: string | null;
  segmentId: string | null;
  normalized: unknown;
  matchResults: unknown;
  resolvedExerciseId: string | null;
  decidedAt: Date | null;
  segmentStartSeconds: string | null;
  segmentEndSeconds: string | null;
};

function toCandidate(row: CandidateJoinRow): CandidateRecord {
  const start = toNumber(row.segmentStartSeconds);
  const end = toNumber(row.segmentEndSeconds);

  return {
    id: row.id,
    inspirationId: row.inspirationId,
    position: row.position,
    status: row.status,
    proposedName: row.proposedName,
    movementPatternRaw: row.movementPatternRaw,
    primaryMusclesRaw: stringList(row.primaryMusclesRaw),
    secondaryMusclesRaw: stringList(row.secondaryMusclesRaw),
    equipmentRaw: stringList(row.equipmentRaw),
    benefits: stringList(row.benefits),
    suggestedRepMin: row.suggestedRepMin,
    suggestedRepMax: row.suggestedRepMax,
    confidence: Number(row.confidence),
    aiRunId: row.aiRunId,
    segmentId: row.segmentId,
    segment:
      start === null || end === null ? null : { startSeconds: start, endSeconds: end },
    normalized: parseNormalized(row.normalized),
    matchResults: parseMatchResults(row.matchResults),
    resolvedExerciseId: row.resolvedExerciseId,
    decidedAt: row.decidedAt,
  };
}

async function listCandidates(inspirationId: string): Promise<CandidateRecord[]> {
  const rows = await db
    .select(candidateColumns)
    .from(exerciseCandidates)
    .leftJoin(
      inspirationSegments,
      eq(inspirationSegments.id, exerciseCandidates.segmentId),
    )
    .where(eq(exerciseCandidates.inspirationId, inspirationId))
    .orderBy(asc(exerciseCandidates.position), asc(exerciseCandidates.id));

  return rows.map(toCandidate);
}

/**
 * Who owns an entry, for the media route's ownership check.
 *
 * Deliberately not scoped to a user: the caller has the session user and the id
 * out of a URL, and the question it needs answered is "whose is this", not
 * "is this mine" — the difference is what lets the route answer 404 for both a
 * missing entry and someone else's.
 */
export async function findInspirationOwner(id: string): Promise<string | null> {
  const [row] = await db
    .select({ userId: inspirations.userId })
    .from(inspirations)
    .where(eq(inspirations.id, id))
    .limit(1);

  return row?.userId ?? null;
}

/** Removes the entry and, by cascade, its media row, segments and candidates. */
export async function deleteInspiration(
  tx: TransactionRunner,
  userId: string,
  id: string,
): Promise<boolean> {
  const deleted = await tx
    .delete(inspirations)
    .where(and(eq(inspirations.id, id), eq(inspirations.userId, userId)))
    .returning({ id: inspirations.id });

  return deleted.length > 0;
}

/**
 * One candidate with the entry it belongs to, or null when it is not this
 * user's. The entry travels with it because a `create_new` decision needs the
 * title and the source URL to write the provenance row.
 */
export async function findCandidate(
  userId: string,
  candidateId: string,
): Promise<CandidateWithInspiration | null> {
  const [row] = await db
    .select({
      ...candidateColumns,
      inspirationUserId: inspirations.userId,
      inspirationStatus: inspirations.status,
      inspirationTitle: inspirations.title,
      inspirationSourceUrl: inspirations.sourceUrl,
    })
    .from(exerciseCandidates)
    .innerJoin(inspirations, eq(inspirations.id, exerciseCandidates.inspirationId))
    .leftJoin(
      inspirationSegments,
      eq(inspirationSegments.id, exerciseCandidates.segmentId),
    )
    .where(and(eq(exerciseCandidates.id, candidateId), eq(inspirations.userId, userId)))
    .limit(1);

  if (!row) return null;

  return {
    ...toCandidate(row),
    inspiration: {
      id: row.inspirationId,
      userId: row.inspirationUserId,
      status: row.inspirationStatus,
      title: row.inspirationTitle,
      sourceUrl: row.inspirationSourceUrl,
    },
  };
}

/**
 * The approved inspiration exercises the next cycle's review may offer.
 *
 * "Recently approved" is expressed as "not planned since it was approved"
 * rather than as a time window: the point of the offer
 * (docs/INSPIRATION_PIPELINE.md "Entering future planning") is that an exercise
 * from the inbox has not made it into a cycle yet, and once it has it is an
 * ordinary knowledge-base exercise. So the anti-join looks for a planned row in
 * any cycle that starts on or after the approval date, and the newest approval
 * per exercise decides which suggestion travels — a person may link the same
 * exercise twice from two clips.
 *
 * One statement so the offer cannot describe a state that never existed. Both
 * rules are anti-joins on the same row, which is what keeps them in the right
 * order: an exercise whose newest approval has already been planned drops out
 * entirely rather than falling back to an older approval that has not.
 */
export async function listApprovedInspirationExercises(
  userId: string,
  tx: TransactionRunner = db,
): Promise<ApprovedInspirationExercise[]> {
  const newer = alias(exerciseCandidates, "newer_candidate");
  const newerInspiration = alias(inspirations, "newer_inspiration");

  const rows = await tx
    .select({
      exerciseId: exercises.id,
      name: exercises.name,
      suggestedRepMin: exerciseCandidates.suggestedRepMin,
      suggestedRepMax: exerciseCandidates.suggestedRepMax,
      decidedAt: exerciseCandidates.decidedAt,
    })
    .from(exerciseCandidates)
    .innerJoin(inspirations, eq(inspirations.id, exerciseCandidates.inspirationId))
    // The join is what guarantees an exercise really exists: a candidate whose
    // exercise was deleted keeps its status but has nothing left to offer.
    .innerJoin(exercises, eq(exercises.id, exerciseCandidates.resolvedExerciseId))
    .where(
      and(
        eq(inspirations.userId, userId),
        inArray(exerciseCandidates.status, [...APPROVED_CANDIDATE_STATUSES]),
        isNotNull(exerciseCandidates.decidedAt),
        // A retired exercise is not offered; the planner would refuse it anyway.
        eq(exercises.active, true),
        // Only what this user can see: an approval that points at somebody
        // else's private exercise is not something a plan of theirs may carry.
        visibleExercisesFor(userId),
        /**
         * The newest approval per exercise, expressed as "no later approval of
         * this exercise exists". The id breaks a tie, so two decisions written
         * in the same transaction still yield one row rather than two.
         */
        notExists(
          tx
            .select({ one: sql`1` })
            .from(newer)
            .innerJoin(newerInspiration, eq(newerInspiration.id, newer.inspirationId))
            .where(
              and(
                eq(newerInspiration.userId, userId),
                inArray(newer.status, [...APPROVED_CANDIDATE_STATUSES]),
                eq(newer.resolvedExerciseId, exerciseCandidates.resolvedExerciseId),
                isNotNull(newer.decidedAt),
                or(
                  gt(newer.decidedAt, exerciseCandidates.decidedAt),
                  and(
                    eq(newer.decidedAt, exerciseCandidates.decidedAt),
                    gt(newer.id, exerciseCandidates.id),
                  ),
                ),
              ),
            ),
        ),
        /** Already planned since it was approved, so it is no longer news. */
        notExists(
          tx
            .select({ one: sql`1` })
            .from(plannedExercises)
            .innerJoin(workoutDays, eq(workoutDays.id, plannedExercises.workoutDayId))
            .innerJoin(trainingCycles, eq(trainingCycles.id, workoutDays.cycleId))
            .where(
              and(
                eq(plannedExercises.exerciseId, exercises.id),
                eq(trainingCycles.userId, userId),
                gte(
                  trainingCycles.startsOn,
                  sql`${exerciseCandidates.decidedAt}::date`,
                ),
              ),
            ),
        ),
      ),
    )
    .orderBy(desc(exerciseCandidates.decidedAt), asc(exercises.name));

  return rows.flatMap((row) =>
    row.decidedAt === null
      ? []
      : [
          {
            exerciseId: row.exerciseId,
            name: row.name,
            suggestedRepMin: row.suggestedRepMin,
            suggestedRepMax: row.suggestedRepMax,
            decidedAt: row.decidedAt,
          },
        ],
  );
}
