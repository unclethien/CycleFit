import "server-only";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { and, eq, inArray } from "drizzle-orm";
import { uuidv7 } from "uuidv7";
import { z } from "zod";

import {
  matchCandidate,
  normalizeCandidate,
  type CatalogExercise,
  type MatchingTaxonomy,
  type VectorMatch,
} from "@/domain/exercises/matching";
import type { InspirationOfferPrompt } from "@/domain/planning/contract";
import type { NextCycleInspirationOffer } from "@/domain/planning/validate-next-cycle";
import type { InspirationApproval } from "@/domain/review";
import {
  candidateSchema,
  inspirationDetailSchema,
  inspirationListItemSchema,
  INSPIRATION_MIME_TYPES,
  MAX_CANDIDATES_PER_INSPIRATION,
  MAX_IMAGE_UPLOAD_BYTES,
  MAX_VIDEO_UPLOAD_BYTES,
  type InspirationCandidate,
  type InspirationDetail,
  type InspirationListItem,
  type InspirationMimeType,
} from "@/lib/inspiration/contract";
import { inspirationProposalSchema } from "@/lib/reviews/contract";
import { getAiGateway, type AiGateway } from "@/server/ai/gateway";
import { db, type TransactionRunner } from "@/server/db/client";
import {
  equipment as equipmentTable,
  exerciseAliases,
  exercises as exercisesTable,
  exerciseSources,
  exerciseVariants,
  movementPatterns as movementPatternsTable,
  muscles as musclesTable,
} from "@/server/db/schema";
import { env } from "@/server/env";
import { normalizeAlias } from "@/server/imports/exercise-database/normalize";
import {
  extractFrames,
  FfmpegUnavailableError,
  probeMedia,
  type RunCommand,
} from "@/server/media/processing/ffmpeg";
import {
  resolveInspirationUrl,
  type LookupFn,
  type PublicHttp,
} from "@/server/media/resolvers";
import { resolveMediaDirectory } from "@/server/media/serve";
import { bytesMatchMime } from "@/server/media/sniff";
import { removeInspirationMedia, writeInspirationMedia } from "@/server/media/store";
import { notifyLater } from "@/server/push/notify";
import {
  findExerciseNamesByIds,
  findMatchingCatalog,
  insertExerciseRow,
  visibleExercisesFor,
  type ExerciseNameRow,
} from "@/server/repositories/exercises";
import {
  attachMedia,
  claimNextPending,
  clearNeedsUpload,
  createInspiration,
  decideCandidate as writeCandidateDecision,
  deleteInspiration as removeInspirationRows,
  findCandidate,
  findInspiration,
  insertCandidates,
  insertSegments,
  listInspirations,
  lockCandidateStatus,
  lockInspirationStatus,
  rollUpInspirationStatus,
  setInspirationStatus,
  updateCandidateMatching,
  updateInspirationDetails,
  type CandidateRecord,
  type InspirationRecord,
  type InspirationWithCandidates,
} from "@/server/repositories/inspirations";
import {
  listEquipment,
  listMovementPatterns,
  listMuscles,
} from "@/server/repositories/taxonomy";
import { upsertInterest } from "@/server/repositories/user-exercise-preferences";
import { semanticSearchExercises } from "@/server/services/exercise-search";

/**
 * The inspiration inbox's IO half (docs/INSPIRATION_PIPELINE.md).
 *
 * Every refusal a person can cause is a returned value rather than an
 * exception: a link to a private host, a file type we do not serve, a name
 * already taken in the library. The route turns each into a status code, and an
 * exception would arrive at the same handler as a genuine fault.
 *
 * The network, the model and ffmpeg are all injected with real defaults, which
 * is what lets the whole pipeline be tested end to end without a socket, a
 * model or a subprocess.
 */

/** What an exercise approved from the inbox records as its provenance. */
const INSPIRATION_ATTRIBUTION = "Approved from the inspiration inbox";

/** The modalities the review's offer can be stated in: sets and repetitions. */
const REP_BASED_MODALITIES: ReadonlySet<string> = new Set(["strength", "bodyweight"]);

/**
 * What deciding a candidate says about the user's interest in the exercise.
 *
 * An exercise they had to create is one the library did not have and they
 * wanted anyway, which is a stronger statement than linking a clip to
 * something already on the shelf. A rejection scores nothing and never reaches
 * the write: it resolves to no exercise.
 */
const INTEREST_SCORES: Record<CandidateDecision["outcome"], number> = {
  reject: 0,
  link: 0.75,
  create_variant: 1,
  create_new: 1,
};

const MODALITIES = [
  "strength",
  "bodyweight",
  "timed",
  "distance",
  "cardio",
  "isometric",
] as const;

export type InspirationServiceDeps = {
  /**
   * The model, or null for a deployment without one. `undefined` means "ask
   * the boot-time binding", which is the production path; null is a caller —
   * or a test — saying deliberately that there is no model.
   */
  gateway?: AiGateway | null;
  http?: PublicHttp;
  lookup?: LookupFn;
  run?: RunCommand;
  now?: () => Date;
  mediaRoot?: string;
};

type ResolvedDeps = {
  gateway: AiGateway | null;
  http?: PublicHttp;
  lookup?: LookupFn;
  run?: RunCommand;
  now: () => Date;
  mediaRoot: string;
};

/**
 * Injected or real, decided once per call.
 *
 * Idempotent, so a caller that already resolved its dependencies — the drain,
 * which resolves once for a whole queue — can hand the resolved object straight
 * back in.
 */
function resolveDeps(deps: InspirationServiceDeps): ResolvedDeps {
  return {
    gateway: deps.gateway === undefined ? getAiGateway() : deps.gateway,
    ...(deps.http ? { http: deps.http } : {}),
    ...(deps.lookup ? { lookup: deps.lookup } : {}),
    ...(deps.run ? { run: deps.run } : {}),
    now: deps.now ?? (() => new Date()),
    mediaRoot: deps.mediaRoot ?? env.MEDIA_STORAGE_PATH,
  };
}

/** Everything a submit can be turned down for; the resolvers decide all of them. */
export type SubmitRefusal =
  "not_http" | "private_host" | "unsupported_type" | "too_large" | "unreachable";

export type SubmitOutcome =
  { ok: true; inspiration: InspirationListItem } | { ok: false; reason: SubmitRefusal };

/**
 * A link, and optionally the title the person typed for it: the same shape the
 * upload route takes for a file's title.
 */
export const submitInspirationSchema = z.strictObject({
  url: z.string().min(1).max(2048),
  title: z.string().trim().min(1).max(200).nullable().optional(),
});

export type SubmitInspiration = z.infer<typeof submitInspirationSchema>;

/**
 * One link in.
 *
 * A resolver that cannot fetch the bytes is not a failure: the entry is stored
 * with `needs_upload` and the screen asks for the file, which is the whole
 * reason the inbox never depends on scraping.
 *
 * A title the person typed wins over one the link carries: they named it for
 * themselves, and the page's own title is only the fallback.
 */
export async function submitInspirationUrl(
  userId: string,
  submission: string | SubmitInspiration,
  deps: InspirationServiceDeps = {},
): Promise<SubmitOutcome> {
  const { url, title: typedTitle = null } =
    typeof submission === "string" ? { url: submission } : submission;
  const resolved = resolveDeps(deps);
  const resolution = await resolveInspirationUrl(url, {
    ...(resolved.http ? { http: resolved.http } : {}),
    ...(resolved.lookup ? { lookup: resolved.lookup } : {}),
  });

  if (resolution.kind === "refused") return { ok: false, reason: resolution.reason };

  // A server's Content-Type is as free as an uploader's: what it sent has to
  // look like what it said before it is stored, let alone probed.
  if (
    resolution.kind === "media" &&
    !bytesMatchMime(resolution.bytes, resolution.mime)
  ) {
    return { ok: false, reason: "unsupported_type" };
  }

  const id = await createInspiration(db, {
    userId,
    sourceUrl: url,
    title: typedTitle ?? resolution.title,
    resolver: resolution.resolver,
    needsUpload: resolution.kind === "upload_needed",
  });

  if (resolution.kind === "media") {
    await storeMedia({
      inspirationId: id,
      bytes: resolution.bytes,
      mime: resolution.mime,
      source: "url_resolved",
      deps: resolved,
    });
  }

  return { ok: true, inspiration: await listItemOf(userId, id) };
}

export type UploadRefusal =
  "unsupported_type" | "too_large" | "not_found" | "processing";

export type UploadOutcome =
  { ok: true; inspiration: InspirationListItem } | { ok: false; reason: UploadRefusal };

export type UploadInspirationInput = {
  /** An entry waiting for its file, or null to create one for these bytes. */
  inspirationId: string | null;
  bytes: Uint8Array;
  mime: string;
  title: string | null;
  notes: string | null;
};

/** The cap for a type: a clip may be five times a photo, and neither is unbounded. */
export function uploadCapFor(mime: InspirationMimeType): number {
  return mime.startsWith("video/") ? MAX_VIDEO_UPLOAD_BYTES : MAX_IMAGE_UPLOAD_BYTES;
}

export function isInspirationMime(mime: string): mime is InspirationMimeType {
  return mime in INSPIRATION_MIME_TYPES;
}

/**
 * The bytes a person attached, for a new entry or for one that asked for them.
 *
 * Type and size are decided before anything is written, so a file we would not
 * serve never reaches the volume and an oversized one never reaches the disk at
 * all.
 */
export async function uploadInspirationMedia(
  userId: string,
  input: UploadInspirationInput,
  deps: InspirationServiceDeps = {},
): Promise<UploadOutcome> {
  const resolved = resolveDeps(deps);

  if (!isInspirationMime(input.mime)) return { ok: false, reason: "unsupported_type" };
  if (input.bytes.byteLength > uploadCapFor(input.mime)) {
    return { ok: false, reason: "too_large" };
  }
  // The declared type is the client's word; the bytes have to agree with it
  // before anything is written or handed to ffprobe.
  if (!bytesMatchMime(input.bytes, input.mime)) {
    return { ok: false, reason: "unsupported_type" };
  }

  const mime = input.mime;
  let inspirationId = input.inspirationId;

  if (inspirationId === null) {
    inspirationId = await createInspiration(db, {
      userId,
      title: input.title,
      notes: input.notes,
      resolver: "upload",
    });
  } else {
    const existing = await findInspiration(userId, inspirationId);
    if (!existing) return { ok: false, reason: "not_found" };

    // An analysis is reading this entry's file and about to write its
    // candidates. Replacing the file now would have it describe one clip and
    // store the result against another.
    if (existing.status === "processing") return { ok: false, reason: "processing" };
  }

  const staged = await stageMedia({
    inspirationId,
    bytes: input.bytes,
    mime,
    deps: resolved,
  });
  const entryId = inspirationId;

  // Re-checked under the entry's lock: the claim skips a locked row, so a drain
  // cannot take the entry between this check and the writes that follow it.
  const refusal = await db.transaction(
    async (tx): Promise<"not_found" | "processing" | null> => {
      const status = await lockInspirationStatus(tx, userId, entryId);
      if (status === null) return "not_found";
      if (status === "processing") return "processing";

      // The person attaching the file is the one who knows what is in it, so the
      // title they typed wins over the one a resolver guessed from a URL.
      await updateInspirationDetails(tx, entryId, {
        title: input.title,
        notes: input.notes,
      });
      await attachStaged(tx, entryId, staged, "upload");
      await clearNeedsUpload(tx, entryId);
      await setInspirationStatus(tx, entryId, "pending");
      return null;
    },
  );
  if (refusal !== null) return { ok: false, reason: refusal };

  return { ok: true, inspiration: await listItemOf(userId, entryId) };
}

type StagedMedia = {
  mime: InspirationMimeType;
  kind: "video" | "image";
  storagePath: string;
  sizeBytes: number;
  probed: ProbedMetadata | null;
};

/**
 * Writes the file and reads what could be read of it.
 *
 * The probe is best-effort on purpose. A duration that could not be read costs
 * the analysis a spread of frame timestamps and nothing else, whereas refusing
 * the upload would lose the file over a missing subprocess — and the drain
 * probes again, where an unreadable clip becomes a failure the user is told
 * about.
 */
async function stageMedia(input: {
  inspirationId: string;
  bytes: Uint8Array;
  mime: InspirationMimeType;
  deps: ResolvedDeps;
}): Promise<StagedMedia> {
  const stored = await writeInspirationMedia({
    root: input.deps.mediaRoot,
    inspirationId: input.inspirationId,
    bytes: input.bytes,
    mime: input.mime,
  });

  const kind = input.mime.startsWith("video/") ? "video" : "image";
  const probed =
    kind === "video"
      ? await probeQuietly(
          absolutePathOf(input.deps.mediaRoot, stored.storagePath),
          input.deps.run,
        )
      : null;

  return {
    mime: input.mime,
    kind,
    storagePath: stored.storagePath,
    sizeBytes: stored.sizeBytes,
    probed,
  };
}

async function attachStaged(
  tx: TransactionRunner,
  inspirationId: string,
  staged: StagedMedia,
  source: "upload" | "url_resolved",
): Promise<void> {
  await attachMedia(tx, {
    inspirationId,
    kind: staged.kind,
    storagePath: staged.storagePath,
    mime: staged.mime,
    sizeBytes: staged.sizeBytes,
    durationSeconds: staged.probed?.durationSeconds ?? null,
    width: staged.probed?.width ?? null,
    height: staged.probed?.height ?? null,
    source,
  });
}

/** A resolver's file for an entry that was just created: no analysis can hold it. */
async function storeMedia(input: {
  inspirationId: string;
  bytes: Uint8Array;
  mime: InspirationMimeType;
  source: "url_resolved";
  deps: ResolvedDeps;
}): Promise<void> {
  const staged = await stageMedia(input);
  await attachStaged(db, input.inspirationId, staged, input.source);
}

type ProbedMetadata = {
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
};

async function probeQuietly(
  path: string | null,
  run: RunCommand | undefined,
): Promise<ProbedMetadata | null> {
  if (path === null) return null;

  try {
    return run ? await probeMedia(path, run) : await probeMedia(path);
  } catch {
    return null;
  }
}

function absolutePathOf(root: string, storagePath: string): string | null {
  const resolution = resolveMediaDirectory(root, storagePath.split("/"));
  return resolution.ok ? resolution.absolutePath : null;
}

export type DrainOutcome = { processed: string[] };

/**
 * Claim and analyse what is waiting, at most a couple of entries per call.
 *
 * The limit is what keeps a request bounded: analysing a clip is a model call
 * with a minute-scale budget, and a queue of ten would be one request nothing
 * survives. The claim skips a row another drain holds, so a second tab neither
 * waits on it nor duplicates the work.
 *
 * The catalog and the taxonomy are read once for the whole call: the ladder
 * scores a candidate against the whole library, and re-reading it per candidate
 * would make the cost quadratic in the queue.
 */
export async function drainInspirations(
  userId: string,
  options: { limit?: number } = {},
  deps: InspirationServiceDeps = {},
): Promise<DrainOutcome> {
  const resolved = resolveDeps(deps);
  const limit = options.limit ?? 2;
  const snapshot = matchingSnapshot(userId);
  const processed: string[] = [];

  for (let taken = 0; taken < limit; taken += 1) {
    const claimed = await claimNextPending(userId, resolved.now());
    if (claimed === null) break;

    await processInspiration(userId, claimed, resolved, snapshot);
    processed.push(claimed.id);
  }

  return { processed };
}

/**
 * One claimed entry, from frames to candidates.
 *
 * Only the stage that turns the file into frames may land the entry in
 * `failed`: that is the one failure the person fixes by attaching something
 * else. Past it the media is known to be fine, so a model or a write that goes
 * wrong leaves the entry in `needs_review`, where the person can still name what
 * they filmed. Either way the entry never stays `processing`: a row nobody will
 * claim again for ten minutes and that says nothing about why is the one state
 * the screen cannot explain.
 */
export async function processInspiration(
  userId: string,
  claimed: InspirationRecord,
  deps: InspirationServiceDeps = {},
  snapshot: MatchingSnapshot = matchingSnapshot(userId),
): Promise<void> {
  const resolved = resolveDeps(deps);

  const prepared = await prepareFrames(userId, claimed, resolved);
  if (prepared === null) return;

  try {
    await analysePrepared(userId, prepared, resolved);
  } catch (error) {
    console.warn(`Analysis of inspiration ${claimed.id} did not complete.`, error);
    await setInspirationStatus(db, claimed.id, "needs_review", {
      failureReason: "analysis_failed",
    });
    return;
  }

  // Scoring is a convenience on top of candidates that are already saved: if it
  // fails the person decides without the suggestions, and the entry is still
  // ready for review.
  try {
    await matchCandidates(userId, claimed.id, snapshot);
  } catch (error) {
    console.warn(`Matching of inspiration ${claimed.id} did not complete.`, error);
  }

  notifyLater(
    userId,
    "inspiration_analyzed",
    {
      title: "Your clip is ready to review",
      body: "Candidate exercises are waiting in your inbox.",
      url: `/inspiration/${claimed.id}`,
      tag: `inspiration:${claimed.id}`,
    },
    `inspiration:${claimed.id}`,
  );
}

type PreparedAnalysis = {
  entry: InspirationWithCandidates;
  media: NonNullable<InspirationWithCandidates["media"]>;
  durationSeconds: number | null;
  frames: Awaited<ReturnType<typeof extractFrames>>;
};

/**
 * The file, turned into frames. Null means the entry was already settled as
 * `failed`.
 *
 * A probe that failed, a file that is gone, a truncated download all mean "the
 * file could not be turned into frames". The user's next step is the same in
 * every one — attach something else — and the reason says so in one word.
 */
async function prepareFrames(
  userId: string,
  claimed: InspirationRecord,
  deps: ResolvedDeps,
): Promise<PreparedAnalysis | null> {
  const entry = await findInspiration(userId, claimed.id);
  const media = entry?.media ?? null;

  // The claim only takes rows that have media, so this is a row whose file went
  // away under us rather than a queue mistake.
  if (!entry || media === null) {
    await setInspirationStatus(db, claimed.id, "failed", {
      failureReason: "media_unreadable",
    });
    return null;
  }

  try {
    const path = absolutePathOf(deps.mediaRoot, media.storagePath);
    if (path === null) throw new Error("Stored media path is not inside the volume.");

    const durationSeconds =
      media.kind === "video" && media.durationSeconds === null
        ? ((await probeQuietly(path, deps.run))?.durationSeconds ?? null)
        : media.durationSeconds;

    const frames = await withTempDir((tmpDir) =>
      extractFrames({
        path,
        durationSeconds,
        tmpDir,
        ...(deps.run ? { run: deps.run } : {}),
      }),
    );

    return { entry, media, durationSeconds, frames };
  } catch (error) {
    await setInspirationStatus(db, claimed.id, "failed", {
      failureReason:
        error instanceof FfmpegUnavailableError
          ? "ffmpeg_unavailable"
          : "media_unreadable",
    });
    return null;
  }
}

async function analysePrepared(
  userId: string,
  prepared: PreparedAnalysis,
  deps: ResolvedDeps,
): Promise<void> {
  const { entry, media, durationSeconds, frames } = prepared;

  if (deps.gateway === null) {
    // No model on this deployment: the entry is ready for the person to name
    // what they saw, which is the documented fallback rather than a failure.
    await setInspirationStatus(db, entry.id, "needs_review");
    return;
  }

  const result = await deps.gateway.analyzeExerciseMedia({
    userId,
    inspirationId: entry.id,
    media: { kind: media.kind, mime: media.mime, durationSeconds },
    frames,
    title: entry.title,
    notes: entry.notes,
  });

  /*
   * A model that could not be reached, or answered with something that is not
   * an analysis, leaves the entry in `needs_review` rather than `failed`: the
   * media is fine and the person can still name what they filmed, which is the
   * fallback every AI feature here has (docs/AI_ARCHITECTURE.md).
   */
  if (result.outcome !== "ok") {
    await setInspirationStatus(db, entry.id, "needs_review", {
      failureReason:
        result.outcome === "failed_validation" ? "analysis_invalid" : "analysis_failed",
    });
    return;
  }

  const analysed = result.data.exercises.slice(0, MAX_CANDIDATES_PER_INSPIRATION);

  if (analysed.length === 0) {
    await setInspirationStatus(db, entry.id, "needs_review", {
      failureReason: "analysis_empty",
    });
    return;
  }

  await db.transaction(async (tx) => {
    const segments = analysed.map((exercise) => exercise.segment);
    const timed = segments.flatMap((segment) => (segment === null ? [] : [segment]));
    const segmentIds = await insertSegments(
      tx,
      timed.map((segment) => ({
        inspirationMediaId: media.id,
        startSeconds: segment.startSeconds,
        endSeconds: segment.endSeconds,
        aiRunId: result.runId,
      })),
    );

    let nextSegment = 0;

    await insertCandidates(
      tx,
      analysed.map((exercise, position) => ({
        inspirationId: entry.id,
        segmentId:
          exercise.segment === null ? null : (segmentIds[nextSegment++] ?? null),
        // The run that proposed it, which is also what tells a screen this
        // candidate is the model's reading and not the user's own.
        aiRunId: result.runId,
        proposedName: exercise.proposedName,
        movementPatternRaw: exercise.movementPatternRaw,
        primaryMusclesRaw: [...exercise.primaryMusclesRaw],
        secondaryMusclesRaw: [...exercise.secondaryMusclesRaw],
        equipmentRaw: [...exercise.equipmentRaw],
        benefits: [...exercise.benefits],
        suggestedRepMin: exercise.suggestedRepMin,
        suggestedRepMax: exercise.suggestedRepMax,
        confidence: exercise.confidence,
        position,
      })),
    );

    await setInspirationStatus(tx, entry.id, "needs_review");
  });
}

async function withTempDir<T>(work: (tmpDir: string) => Promise<T>): Promise<T> {
  const tmpDir = await mkdtemp(join(tmpdir(), "cyclefit-frames-"));

  try {
    return await work(tmpDir);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
}

/**
 * The catalog and the taxonomy behind the ladder, read at most once.
 *
 * Lazy promises rather than eager reads: a drain that claims nothing, or an
 * entry that fails before a candidate exists, must not pay for a catalog scan.
 */
export type MatchingSnapshot = {
  catalog: () => Promise<readonly CatalogExercise[]>;
  taxonomy: () => Promise<MatchingTaxonomy>;
};

export function matchingSnapshot(viewerId: string): MatchingSnapshot {
  let catalog: Promise<CatalogExercise[]> | null = null;
  let taxonomy: Promise<MatchingTaxonomy> | null = null;

  return {
    catalog: () => (catalog ??= findMatchingCatalog(viewerId)),
    taxonomy: () =>
      (taxonomy ??= Promise.all([
        listMuscles(),
        listEquipment(),
        listMovementPatterns(),
      ]).then(([muscles, equipment, movementPatterns]) => ({
        muscles: muscles.map((muscle) => ({ slug: muscle.slug, name: muscle.name })),
        equipment: equipment.map((item) => ({ slug: item.slug, name: item.name })),
        movementPatterns: movementPatterns.map((pattern) => ({
          slug: pattern.slug,
          name: pattern.name,
        })),
      }))),
  };
}

/**
 * Runs the ladder for every candidate still waiting on a decision.
 *
 * It never resolves anything: the ladder only scores, and
 * `resolved_exercise_id` is written by a person's click alone
 * (docs/INSPIRATION_PIPELINE.md).
 */
export async function matchCandidates(
  userId: string,
  inspirationId: string,
  snapshot: MatchingSnapshot = matchingSnapshot(userId),
): Promise<void> {
  const entry = await findInspiration(userId, inspirationId);
  if (!entry) return;

  const pending = entry.candidates.filter(
    (candidate) => candidate.status === "pending_review",
  );
  if (pending.length === 0) return;

  const [catalog, taxonomy] = await Promise.all([
    snapshot.catalog(),
    snapshot.taxonomy(),
  ]);

  for (const candidate of pending) {
    const normalized = normalizeCandidate(
      {
        proposedName: candidate.proposedName,
        movementPatternRaw: candidate.movementPatternRaw,
        primaryMusclesRaw: candidate.primaryMusclesRaw,
        secondaryMusclesRaw: candidate.secondaryMusclesRaw,
        equipmentRaw: candidate.equipmentRaw,
      },
      taxonomy,
    );

    let matchResults = matchCandidate(normalized, catalog, { vector: null });

    // The vector rung costs a network call, so it is only asked for when the
    // cheap rungs left the candidate unresolved — which is also the only time
    // the ladder would have reached it.
    if (!matchResults.confident) {
      const vector = await vectorMatches(userId, candidate.proposedName);
      if (vector !== null) {
        matchResults = matchCandidate(normalized, catalog, { vector });
      }
    }

    await updateCandidateMatching(db, candidate.id, { normalized, matchResults });
  }
}

/**
 * The semantic rung, or null when this deployment has no vector store.
 *
 * Reuses the library's own semantic search rather than re-wiring the embedding
 * client: it already answers "switched off", "misconfigured" and "upstream
 * failed" as values, and all three mean the same thing here — the rung is
 * skipped and the rest of the ladder is unaffected.
 */
async function vectorMatches(
  userId: string,
  query: string,
): Promise<VectorMatch[] | null> {
  if (!env.ENABLE_EMBEDDINGS) return null;

  const found = await semanticSearchExercises({ query, limit: 5, viewerId: userId });
  if (!found.ok) return null;

  return found.rows.map((row) => ({ exerciseId: row.id, score: row.score }));
}

export const nameCandidateSchema = z.strictObject({
  name: z.string().trim().min(1).max(120),
  repMin: z.int().min(1).max(100).nullish(),
  repMax: z.int().min(1).max(100).nullish(),
});

export type NameCandidateInput = z.infer<typeof nameCandidateSchema>;

export type NameCandidateOutcome =
  | { ok: true; inspiration: InspirationDetail }
  | { ok: false; reason: "not_found" | "too_many_candidates" };

/**
 * The candidate a person named themselves.
 *
 * `ai_run_id` is null and the confidence is 1, which is the honest reading of
 * both fields: no model was involved, and the name is not a guess. It still
 * goes through the ladder afterwards, because "I know what this is called" and
 * "is it already in the library" are different questions.
 */
export async function nameCandidate(
  userId: string,
  inspirationId: string,
  input: NameCandidateInput,
): Promise<NameCandidateOutcome> {
  const entry = await findInspiration(userId, inspirationId);
  if (!entry) return { ok: false, reason: "not_found" };

  if (entry.candidates.length >= MAX_CANDIDATES_PER_INSPIRATION) {
    return { ok: false, reason: "too_many_candidates" };
  }

  const position = entry.candidates.reduce(
    (highest, candidate) => Math.max(highest, candidate.position + 1),
    0,
  );

  await db.transaction(async (tx) => {
    await insertCandidates(tx, [
      {
        inspirationId: entry.id,
        aiRunId: null,
        proposedName: input.name,
        suggestedRepMin: input.repMin ?? null,
        suggestedRepMax: input.repMax ?? null,
        confidence: 1,
        position,
      },
    ]);

    await setInspirationStatus(tx, entry.id, "needs_review");
  });

  await matchCandidates(userId, entry.id);

  const detail = await getInspirationDetail(userId, entry.id);
  if (detail === null) return { ok: false, reason: "not_found" };

  return { ok: true, inspiration: detail };
}

const taxonomySlugs = z.array(z.string().min(1).max(80));
const taxonomySlug = z.string().min(1).max(80);

export const candidateDecisionSchema = z.discriminatedUnion("outcome", [
  z.strictObject({ outcome: z.literal("link"), exerciseId: z.uuid() }),
  z.strictObject({
    outcome: z.literal("create_variant"),
    baseExerciseId: z.uuid(),
    relationship: z.enum(["variation", "progression", "regression", "equipment_swap"]),
    modality: z.enum(MODALITIES),
    /**
     * Required, not optional: the planner buckets a cycle by movement pattern
     * and reads only the rank-1 row, so an exercise created without one can
     * never be planned — which is the whole point of approving it.
     */
    movementPatternSlug: taxonomySlug,
    muscleSlugs: taxonomySlugs.min(1).max(6),
    equipmentSlugs: taxonomySlugs.max(4),
  }),
  z.strictObject({
    outcome: z.literal("create_new"),
    modality: z.enum(MODALITIES),
    movementPatternSlug: taxonomySlug,
    muscleSlugs: taxonomySlugs.min(1).max(6),
    equipmentSlugs: taxonomySlugs.max(4),
  }),
  z.strictObject({ outcome: z.literal("reject") }),
]);

export type CandidateDecision = z.infer<typeof candidateDecisionSchema>;

export type DecisionRefusal =
  "not_found" | "already_decided" | "slug_taken" | "unknown_taxonomy";

export type DecisionOutcome =
  | { ok: true; inspiration: InspirationDetail; exerciseId: string | null }
  | { ok: false; reason: DecisionRefusal };

type DecisionWrite =
  { ok: true; exerciseId: string | null } | { ok: false; reason: DecisionRefusal };

/**
 * One candidate resolved, in one commit.
 *
 * Each outcome is several writes describing one decision, so each is one
 * transaction: an exercise with no variant link, or a candidate marked `linked`
 * beside an alias that never landed, would be a library the user cannot make
 * sense of afterwards. The entry's own status is recomputed from its candidates
 * at the end rather than set here, because an entry with three candidates can
 * be half-decided and its status has to describe all of them.
 */
export async function decideCandidate(
  userId: string,
  candidateId: string,
  decision: CandidateDecision,
  deps: InspirationServiceDeps = {},
): Promise<DecisionOutcome> {
  const resolved = resolveDeps(deps);
  const candidate = await findCandidate(userId, candidateId);

  if (!candidate) return { ok: false, reason: "not_found" };

  // A decided candidate is a library row somebody already created; deciding it
  // again would either duplicate that row or silently orphan it.
  if (candidate.status !== "pending_review") {
    return { ok: false, reason: "already_decided" };
  }

  const decidedAt = resolved.now();
  const inspirationId = candidate.inspiration.id;

  // The check above read the candidate outside any lock. The status is read
  // again under the candidate's row lock, and the write that settles it is
  // guarded on it still being pending, so two decisions racing each other cannot
  // both create their exercise: the loser is rolled back whole.
  let written: DecisionWrite;
  try {
    written = await db.transaction<DecisionWrite>(async (tx) => {
      const status = await lockCandidateStatus(tx, candidateId);
      if (status === null) return { ok: false, reason: "not_found" };
      if (status !== "pending_review") return { ok: false, reason: "already_decided" };

      return writeDecision(tx, { userId, candidateId, candidate, decision, decidedAt });
    });
  } catch (error) {
    if (error instanceof CandidateAlreadyDecidedError) {
      return { ok: false, reason: "already_decided" };
    }
    throw error;
  }

  if (!written.ok) return written;

  /*
   * The decision, recorded as what this user thinks of the exercise.
   *
   * This is the only place the app learns that somebody went looking for a
   * movement rather than being offered it, and the review's refresh ranking
   * puts exactly that ahead of anything it found in the library itself. A
   * rejection scores nothing because it resolved to no exercise — there is
   * nothing to hold an opinion about.
   */
  if (written.exerciseId !== null) {
    await upsertInterest(db, {
      userId,
      exerciseId: written.exerciseId,
      interestScore: INTEREST_SCORES[decision.outcome],
      decidedAt,
    });
  }

  await rollUpInspirationStatus(db, inspirationId);

  const detail = await getInspirationDetail(userId, inspirationId);
  if (detail === null) return { ok: false, reason: "not_found" };

  return { ok: true, inspiration: detail, exerciseId: written.exerciseId };
}

class CandidateAlreadyDecidedError extends Error {
  constructor() {
    super("The candidate was decided by another request.");
    this.name = "CandidateAlreadyDecidedError";
  }
}

/**
 * Settles the candidate, or aborts the whole decision when somebody else
 * already did. Throwing is what rolls back the exercise written just before.
 */
async function settleCandidate(
  tx: TransactionRunner,
  candidateId: string,
  settlement: Parameters<typeof writeCandidateDecision>[2],
): Promise<void> {
  const settled = await writeCandidateDecision(tx, candidateId, settlement);
  if (!settled) throw new CandidateAlreadyDecidedError();
}

async function writeDecision(
  tx: TransactionRunner,
  input: {
    userId: string;
    candidateId: string;
    candidate: NonNullable<Awaited<ReturnType<typeof findCandidate>>>;
    decision: CandidateDecision;
    decidedAt: Date;
  },
): Promise<DecisionWrite> {
  const { userId, candidateId, candidate, decision, decidedAt } = input;

  switch (decision.outcome) {
    case "reject": {
      await settleCandidate(tx, candidateId, { status: "rejected", decidedAt });
      return { ok: true, exerciseId: null };
    }

    case "link": {
      // Another user's private exercise answers exactly like one that does not
      // exist: linking to it would otherwise confirm it is there.
      const [target] = await tx
        .select({ id: exercisesTable.id, name: exercisesTable.name })
        .from(exercisesTable)
        .where(
          and(
            eq(exercisesTable.id, decision.exerciseId),
            eq(exercisesTable.active, true),
            visibleExercisesFor(userId),
          ),
        )
        .limit(1);

      if (!target) return { ok: false, reason: "not_found" };

      await recordAlias(tx, userId, target.id, target.name, candidate.proposedName);
      await settleCandidate(tx, candidateId, {
        status: "linked",
        resolvedExerciseId: target.id,
        decidedAt,
      });

      return { ok: true, exerciseId: target.id };
    }

    case "create_variant":
    case "create_new": {
      if (decision.outcome === "create_variant") {
        const [base] = await tx
          .select({ id: exercisesTable.id })
          .from(exercisesTable)
          .where(
            and(
              eq(exercisesTable.id, decision.baseExerciseId),
              visibleExercisesFor(userId),
            ),
          )
          .limit(1);

        if (!base) return { ok: false, reason: "not_found" };
      }

      const known = await taxonomyExists(tx, {
        movementPatternSlug: decision.movementPatternSlug,
        muscleSlugs: decision.muscleSlugs,
        equipmentSlugs: decision.equipmentSlugs,
      });
      if (!known) return { ok: false, reason: "unknown_taxonomy" };

      const sourceId = await ensureInspirationSource(tx, userId, candidate.inspiration);
      const created = await insertExerciseRow(tx, {
        name: candidate.proposedName,
        modality: decision.modality,
        // The user owns it, exactly as they own a hand-created exercise: the
        // importer's conflict guard reads a null `created_by` as its own and
        // would overwrite the row on the next workbook run.
        createdBy: userId,
        sourceId,
        attribution: INSPIRATION_ATTRIBUTION,
        // What makes the new exercise plannable rather than library-only.
        movementPatternSlug: decision.movementPatternSlug,
        muscleSlugs: [...decision.muscleSlugs],
        equipmentSlugs: [...decision.equipmentSlugs],
      });

      if (!created.ok) return { ok: false, reason: "slug_taken" };

      if (decision.outcome === "create_variant") {
        await tx.insert(exerciseVariants).values({
          id: uuidv7(),
          baseExerciseId: decision.baseExerciseId,
          variantExerciseId: created.id,
          relationship: decision.relationship,
        });
      }

      await settleCandidate(tx, candidateId, {
        status:
          decision.outcome === "create_variant" ? "created_variant" : "created_new",
        resolvedExerciseId: created.id,
        decidedAt,
      });

      return { ok: true, exerciseId: created.id };
    }
  }
}

/**
 * The provenance row for one inspiration, created once.
 *
 * Per inspiration rather than per candidate: the clip is the source, and two
 * exercises spotted in the same clip came from the same place. Matched on the
 * URL where there is one and on the name otherwise, which is what lets a second
 * candidate of the same entry reuse the row.
 */
async function ensureInspirationSource(
  tx: TransactionRunner,
  userId: string,
  inspiration: { id: string; title: string | null; sourceUrl: string | null },
): Promise<string> {
  const name = sourceNameFor(inspiration);

  // Matched within the owner's own sources only: the same URL saved by two
  // people is two sources, so neither can see, reuse or learn of the other's.
  const [existing] = await tx
    .select({ id: exerciseSources.id })
    .from(exerciseSources)
    .where(
      and(
        eq(exerciseSources.kind, "inspiration"),
        eq(exerciseSources.ownerId, userId),
        inspiration.sourceUrl === null
          ? eq(exerciseSources.name, name)
          : eq(exerciseSources.url, inspiration.sourceUrl),
      ),
    )
    .limit(1);

  if (existing) return existing.id;

  const id = uuidv7();
  await tx.insert(exerciseSources).values({
    id,
    name,
    url: inspiration.sourceUrl,
    kind: "inspiration",
    attribution: INSPIRATION_ATTRIBUTION,
    ownerId: userId,
  });

  return id;
}

function sourceNameFor(inspiration: {
  title: string | null;
  sourceUrl: string | null;
}): string {
  const title = inspiration.title?.trim() ?? "";
  if (title !== "") return title;

  if (inspiration.sourceUrl !== null) {
    try {
      return new URL(inspiration.sourceUrl).host;
    } catch {
      // A stored URL that will not parse is still a source; it is named the
      // way an entry with no URL at all is named.
    }
  }

  return "Inspiration upload";
}

/**
 * The alias that records what the user called this exercise.
 *
 * Only when the name is genuinely new: the point of the row is that a future
 * clip using the same words matches at the alias rung, and an alias equal to
 * the exercise's own name teaches the ladder nothing. A collision is tolerated
 * because the same words may already be one of its aliases. The alias is the
 * user's own: their search and matching read it, nobody else's does.
 */
async function recordAlias(
  tx: TransactionRunner,
  userId: string,
  exerciseId: string,
  exerciseName: string,
  proposedName: string,
): Promise<void> {
  const normalized = normalizeAlias(proposedName);
  if (normalized === "" || normalized === normalizeAlias(exerciseName)) return;

  await tx
    .insert(exerciseAliases)
    .values({
      id: uuidv7(),
      exerciseId,
      alias: proposedName,
      normalizedAlias: normalized,
      source: "inspiration",
      ownerId: userId,
    })
    .onConflictDoNothing();
}

/**
 * Whether every slug a create names exists.
 *
 * Checked before the insert because the shared exercise write treats an unknown
 * muscle slug as an aborted transaction — the right default there, since an
 * exercise with no muscles is invisible in the library, and the wrong answer for
 * a route, which owes the caller a 400 rather than a 500.
 */
async function taxonomyExists(
  tx: TransactionRunner,
  named: {
    movementPatternSlug: string;
    muscleSlugs: readonly string[];
    equipmentSlugs: readonly string[];
  },
): Promise<boolean> {
  const { movementPatternSlug, muscleSlugs, equipmentSlugs } = named;

  // One after another rather than concurrently: these run on the decision's
  // transaction, and a transaction is one connection — overlapping queries on
  // it are not something the driver supports.
  const patternRows = await tx
    .select({ slug: movementPatternsTable.slug })
    .from(movementPatternsTable)
    .where(eq(movementPatternsTable.slug, movementPatternSlug))
    .limit(1);
  if (patternRows.length !== 1) return false;

  const muscleRows = await tx
    .select({ slug: musclesTable.slug })
    .from(musclesTable)
    .where(inArray(musclesTable.slug, [...muscleSlugs]));
  if (muscleRows.length !== new Set(muscleSlugs).size) return false;

  if (equipmentSlugs.length === 0) return true;

  const equipmentRows = await tx
    .select({ slug: equipmentTable.slug })
    .from(equipmentTable)
    .where(inArray(equipmentTable.slug, [...equipmentSlugs]));

  return equipmentRows.length === new Set(equipmentSlugs).size;
}

export type DeleteOutcome = { ok: true } | { ok: false; reason: "not_found" };

/**
 * Removes an entry, its candidates and its file.
 *
 * The rows go first and the file after: a file with no row is invisible waste
 * that a second delete of the same entry clears, while a row pointing at a file
 * that is gone is a card the screen cannot render.
 */
export async function deleteInspiration(
  userId: string,
  id: string,
  deps: InspirationServiceDeps = {},
): Promise<DeleteOutcome> {
  const resolved = resolveDeps(deps);
  const removed = await db.transaction((tx) => removeInspirationRows(tx, userId, id));

  if (!removed) return { ok: false, reason: "not_found" };

  await removeInspirationMedia({ root: resolved.mediaRoot, inspirationId: id });

  return { ok: true };
}

/** The inbox as the list screen reads it. */
export async function getInspirationList(
  userId: string,
): Promise<InspirationListItem[]> {
  const entries = await listInspirations(userId);

  return entries.map((entry) =>
    inspirationListItemSchema.parse({
      ...listFields(entry),
      candidates: {
        total: entry.candidateCount,
        pendingReview: entry.pendingReviewCount,
      },
    }),
  );
}

/** One entry with its candidates, or null when it is not this user's. */
export async function getInspirationDetail(
  userId: string,
  id: string,
): Promise<InspirationDetail | null> {
  const entry = await findInspiration(userId, id);
  if (!entry) return null;

  const names = await exerciseNamesFor(entry, userId);

  return inspirationDetailSchema.parse({
    ...listFields(entry),
    candidates: entry.candidates.map((candidate) => candidateView(candidate, names)),
    notes: entry.notes,
  });
}

/** The card the write endpoints answer with, read back from what was stored. */
async function listItemOf(userId: string, id: string): Promise<InspirationListItem> {
  const entry = await findInspiration(userId, id);

  // The row was written in this request; a null here would mean it vanished
  // between the insert and the read, which no caller has a better answer for.
  if (!entry) throw new Error("Inspiration disappeared after it was written.");

  return inspirationListItemSchema.parse({
    ...listFields(entry),
    candidates: {
      total: entry.candidates.length,
      pendingReview: entry.candidates.filter(
        (candidate) => candidate.status === "pending_review",
      ).length,
    },
  });
}

/**
 * The cache namespace a private media URL is emitted under, as `?v=`.
 *
 * Private uploads used to be answered `private, max-age=86400`, so a browser
 * that showed one may still hold it in its HTTP cache under the bare URL, fresh
 * for up to a day, and would hand it to whoever asked by that URL on the same
 * browser — the next account included — without the media route running. The
 * route now answers `private, no-store`, which stops new entries, but it cannot
 * reach back into a cache that no longer asks it anything. A browser's HTTP
 * cache is keyed by the whole URL, query included, so an upgraded page asking
 * for `…?v=2` never matches an entry stored under the old one.
 *
 * Fixed rather than per-request: the point is one new namespace, not a
 * cache-buster, and `no-store` already keeps every new answer out of the cache,
 * so a changing value would buy nothing but a new URL on every render. The
 * route ignores the query and still serves the bare URL, which
 * stored paths and pages rendered before the upgrade carry. Bump it only if
 * private answers are ever again sent something a cache may keep.
 */
const PRIVATE_MEDIA_URL_VERSION = "2";

/** The fields a list item and a detail share, in wire shape. */
function listFields(entry: {
  id: string;
  status: string;
  title: string | null;
  sourceUrl: string | null;
  resolver: string | null;
  needsUpload: boolean;
  failureReason: string | null;
  createdAt: Date;
  media: {
    kind: string;
    storagePath: string;
    durationSeconds: number | null;
    width: number | null;
    height: number | null;
  } | null;
}): Record<string, unknown> {
  return {
    id: entry.id,
    status: entry.status,
    title: entry.title,
    sourceUrl: entry.sourceUrl,
    resolver: entry.resolver,
    needsUpload: entry.needsUpload,
    failureReason: entry.failureReason,
    createdAt: entry.createdAt.toISOString(),
    media:
      entry.media === null
        ? null
        : {
            kind: entry.media.kind,
            // The route behind this path checks the owner before it serves a
            // byte; the id in the middle is what it looks the entry up by. The
            // query is the cache namespace, not part of the stored path.
            url: `/media/${entry.media.storagePath}?v=${PRIVATE_MEDIA_URL_VERSION}`,
            durationSeconds: entry.media.durationSeconds,
            width: entry.media.width,
            height: entry.media.height,
          },
  };
}

/**
 * Names for every exercise a candidate points at, resolved server-side.
 *
 * The review screen renders a ranked list of matches and, for a decided
 * candidate, a link to the exercise it became; fetching a name per row from the
 * browser would make the screen's request count a function of how well the
 * ladder did.
 */
async function exerciseNamesFor(
  entry: InspirationWithCandidates,
  viewerId: string,
): Promise<Map<string, ExerciseNameRow>> {
  const ids = new Set<string>();

  for (const candidate of entry.candidates) {
    if (candidate.resolvedExerciseId !== null) ids.add(candidate.resolvedExerciseId);
    for (const ranked of candidate.matchResults?.ranked ?? []) {
      ids.add(ranked.exerciseId);
    }
  }

  const rows = await findExerciseNamesByIds([...ids], viewerId);

  return new Map(rows.map((row) => [row.id, row]));
}

function candidateView(
  candidate: CandidateRecord,
  names: Map<string, ExerciseNameRow>,
): InspirationCandidate {
  const resolved =
    candidate.resolvedExerciseId === null
      ? null
      : (names.get(candidate.resolvedExerciseId) ?? null);

  return candidateSchema.parse({
    id: candidate.id,
    position: candidate.position,
    status: candidate.status,
    proposedName: candidate.proposedName,
    movementPatternRaw: candidate.movementPatternRaw,
    primaryMusclesRaw: candidate.primaryMusclesRaw,
    secondaryMusclesRaw: candidate.secondaryMusclesRaw,
    equipmentRaw: candidate.equipmentRaw,
    benefits: candidate.benefits,
    suggestedRepMin: candidate.suggestedRepMin,
    suggestedRepMax: candidate.suggestedRepMax,
    confidence: candidate.confidence,
    segment: candidate.segment,
    normalized: candidate.normalized,
    matchResults: candidate.matchResults,
    fromModel: candidate.aiRunId !== null,
    resolvedExercise:
      resolved === null
        ? null
        : { id: resolved.id, name: resolved.name, slug: resolved.slug },
    decidedAt: candidate.decidedAt?.toISOString() ?? null,
    matchedExercises: (candidate.matchResults?.ranked ?? []).flatMap((ranked) => {
      const row = names.get(ranked.exerciseId);
      return row ? [{ id: row.id, name: row.name, slug: row.slug }] : [];
    }),
  });
}

/**
 * The approvals the next review may offer, narrowed to what a plan could carry.
 *
 * The offer is stated in sets and repetitions, and gate 7 refuses a rep range on
 * a timed, isometric, distance or cardio exercise — so offering one would
 * produce an action the planner can only fail. Those approvals stay in the
 * library; they are just never proposed for a cycle.
 */
export async function listOfferableApprovals(
  approvals: readonly InspirationApproval[],
  viewerId: string,
  tx: TransactionRunner = db,
): Promise<InspirationApproval[]> {
  if (approvals.length === 0) return [];

  const rows = await findExerciseNamesByIds(
    approvals.map((approval) => approval.exerciseId),
    viewerId,
    tx,
  );
  const repBased = new Set(
    rows.filter((row) => REP_BASED_MODALITIES.has(row.modality)).map((row) => row.id),
  );

  return approvals.filter((approval) => repBased.has(approval.exerciseId));
}

/** One review action as the offer is read out of it. */
export type ReviewActionRow = {
  id: string;
  action: string;
  blocked: boolean;
  proposed: unknown;
};

export type InspirationOffer = {
  actionId: string;
  exercises: InspirationOfferPrompt[];
};

/**
 * The inspiration offer a review is carrying, or null when it made none.
 *
 * Read from the raw action rather than through the planner's target bundle: the
 * proposal is a list of exercises, not a set of targets, and the bundle parser
 * reads it as "proposes nothing" — which gate 13 would then refuse for every
 * row citing it.
 *
 * Pure, so the generation path and the approval re-check derive the same offer
 * from the same review.
 */
export function inspirationOfferOf(
  actions: readonly ReviewActionRow[],
): InspirationOffer | null {
  const action = actions.find(
    (row) => row.action === "introduce_inspiration_exercise" && !row.blocked,
  );
  if (!action) return null;

  const proposal = inspirationProposalSchema.safeParse(action.proposed);
  if (!proposal.success || proposal.data.exercises.length === 0) return null;

  return {
    actionId: action.id,
    exercises: proposal.data.exercises.map((exercise) => ({
      actionId: action.id,
      exerciseId: exercise.exerciseId,
      name: exercise.name,
      sets: exercise.sets,
      repMin: exercise.repMin,
      repMax: exercise.repMax,
    })),
  };
}

/** The same offer in the shape gate 13 reads. */
export function inspirationGateOffer(
  offer: InspirationOffer | null,
): NextCycleInspirationOffer | null {
  if (offer === null) return null;

  return {
    actionId: offer.actionId,
    exercises: new Map(
      offer.exercises.map((exercise) => [
        exercise.exerciseId,
        { sets: exercise.sets, repMin: exercise.repMin, repMax: exercise.repMax },
      ]),
    ),
  };
}
