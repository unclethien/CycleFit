import { z } from "zod";

/**
 * The inspiration inbox as both sides of the wire see it.
 *
 * Shared by the server that ingests media and the client that reviews the
 * candidates it produced, so this module stays free of `src/server/` and of
 * anything that reaches for a database or the filesystem — a screen importing
 * it must not drag the pool into the browser bundle.
 *
 * The two jsonb envelopes (`matchResults`, `normalized`) are pinned here
 * because they are written by the matching ladder, stored on
 * `exercise_candidates`, and rendered by the review screen: one schema is what
 * keeps those three in step. A stored envelope that does not parse is read as
 * `null` rather than thrown on — a candidate whose match list cannot be
 * understood is still reviewable by hand, which is the whole fallback of this
 * feature.
 */

/** `inspirations.status`, the entry-level lifecycle. */
export const INSPIRATION_STATUSES = [
  "pending",
  "processing",
  "needs_review",
  "approved",
  "rejected",
  "failed",
] as const;
export type InspirationStatus = (typeof INSPIRATION_STATUSES)[number];

/** `exercise_candidates.status`: one detected exercise resolves on its own. */
export const CANDIDATE_STATUSES = [
  "pending_review",
  "linked",
  "created_new",
  "created_variant",
  "rejected",
] as const;
export type CandidateStatus = (typeof CANDIDATE_STATUSES)[number];

/**
 * Which resolver produced an entry. `upload` is not URL-based: it is what a
 * file attached by hand is recorded as, including after a platform resolver
 * asked for one.
 */
export const INSPIRATION_RESOLVERS = [
  "instagram",
  "tiktok",
  "youtube",
  "generic",
  "upload",
] as const;
export type InspirationResolver = (typeof INSPIRATION_RESOLVERS)[number];

/**
 * The only media types accepted, mapped to the extension stored on disk.
 *
 * A whitelist keyed by mime: the extension the media route later serves a file
 * under is derived from this map, so a type that is not here has nowhere to be
 * written and nothing to be served as. The declared type is then checked
 * against the file's leading bytes (`src/server/media/sniff.ts`).
 */
export const INSPIRATION_MIME_TYPES = {
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "video/webm": "webm",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
} as const;
export type InspirationMimeType = keyof typeof INSPIRATION_MIME_TYPES;

export const MAX_VIDEO_UPLOAD_BYTES = 60 * 1024 * 1024;
export const MAX_IMAGE_UPLOAD_BYTES = 12 * 1024 * 1024;
export const MAX_URL_MEDIA_BYTES = 40 * 1024 * 1024;

/** One clip yields at most this many candidates; the rest are dropped. */
export const MAX_CANDIDATES_PER_INSPIRATION = 6;

/** Bumped whenever `MatchResults` changes shape. */
export const MATCH_RESULTS_SCHEMA_VERSION = 1;

/** The matching ladder's rungs, in the order they run. */
export const MATCH_RUNGS = ["exact", "alias", "fuzzy", "structured", "vector"] as const;
export type MatchRung = (typeof MATCH_RUNGS)[number];

/**
 * What the ladder found, rung by rung.
 *
 * Kept as a per-rung record and not only a ranked list so the review screen can
 * say *why* an exercise is being offered ("exact name match" reads very
 * differently from "0.62 fuzzy"), and so a rung that never ran is visibly
 * `skipped` rather than indistinguishable from one that found nothing.
 */
export const matchResultsSchema = z.strictObject({
  schemaVersion: z.literal(MATCH_RESULTS_SCHEMA_VERSION),
  rungs: z.array(
    z.strictObject({
      rung: z.enum(MATCH_RUNGS),
      outcome: z.enum(["hit", "miss", "skipped"]),
      matches: z
        .array(
          z.strictObject({ exerciseId: z.string(), score: z.number().min(0).max(1) }),
        )
        .max(5),
    }),
  ),
  ranked: z
    .array(
      z.strictObject({
        exerciseId: z.string(),
        score: z.number().min(0).max(1),
        rung: z.enum(MATCH_RUNGS),
        confident: z.boolean(),
      }),
    )
    .max(10),
  confident: z.boolean(),
});
export type MatchResults = z.infer<typeof matchResultsSchema>;

/**
 * The candidate's raw strings mapped onto controlled taxonomy slugs.
 *
 * `unresolved` is the honest half: a raw muscle or piece of equipment that no
 * taxonomy row matches is never invented as a new row (PRODUCT_SPEC §10), it is
 * listed here for the human deciding what to do with the candidate.
 */
export const normalizedCandidateSchema = z.strictObject({
  name: z.string(),
  slug: z.string(),
  movementPatternSlug: z.string().nullable(),
  primaryMuscleSlugs: z.array(z.string()),
  secondaryMuscleSlugs: z.array(z.string()),
  equipmentSlugs: z.array(z.string()),
  unresolved: z.array(
    z.strictObject({
      field: z.enum([
        "movementPattern",
        "primaryMuscle",
        "secondaryMuscle",
        "equipment",
      ]),
      value: z.string(),
    }),
  ),
});
export type NormalizedCandidate = z.infer<typeof normalizedCandidateSchema>;

/**
 * Why processing could not finish, stored on `inspirations.failure_reason`.
 *
 * The two `analysis_*`-prefixed halves differ in where they land the entry: an
 * analysis that failed, came back invalid or came back empty leaves the entry in
 * `needs_review` with no candidates so the user can still name the exercise
 * (the AI_ARCHITECTURE fallback), while unreadable media or a missing ffmpeg
 * leaves nothing to review and lands in `failed`.
 */
export const INSPIRATION_FAILURE_REASONS = [
  "media_unreadable",
  "ffmpeg_unavailable",
  "analysis_failed",
  "analysis_invalid",
  "analysis_empty",
] as const;
export type InspirationFailureReason = (typeof INSPIRATION_FAILURE_REASONS)[number];

/** Whether the stored file is played or shown. */
export const INSPIRATION_MEDIA_KINDS = ["video", "image"] as const;
export type InspirationMediaKind = (typeof INSPIRATION_MEDIA_KINDS)[number];

export const inspirationMediaViewSchema = z.strictObject({
  kind: z.enum(INSPIRATION_MEDIA_KINDS),
  /**
   * `/media/inspirations/<inspirationId>/<file>?v=2`, served with an owner
   * check and `private, no-store`. The query is a cache namespace, not part of
   * the stored path; see `PRIVATE_MEDIA_URL_VERSION` in
   * src/server/services/inspirations.ts.
   */
  url: z.string().min(1),
  durationSeconds: z.number().nullable(),
  width: z.number().nullable(),
  height: z.number().nullable(),
});
export type InspirationMediaView = z.infer<typeof inspirationMediaViewSchema>;

export const inspirationListItemSchema = z.strictObject({
  id: z.uuid(),
  status: z.enum(INSPIRATION_STATUSES),
  title: z.string().nullable(),
  sourceUrl: z.string().nullable(),
  resolver: z.enum(INSPIRATION_RESOLVERS).nullable(),
  /** A link the resolvers could not fetch; the card asks for a file instead. */
  needsUpload: z.boolean(),
  failureReason: z.enum(INSPIRATION_FAILURE_REASONS).nullable(),
  createdAt: z.iso.datetime(),
  media: inspirationMediaViewSchema.nullable(),
  candidates: z.strictObject({
    total: z.int().nonnegative(),
    pendingReview: z.int().nonnegative(),
  }),
});
export type InspirationListItem = z.infer<typeof inspirationListItemSchema>;

export const candidateSchema = z.strictObject({
  id: z.uuid(),
  position: z.int().nonnegative(),
  status: z.enum(CANDIDATE_STATUSES),
  proposedName: z.string().min(1),
  movementPatternRaw: z.string().nullable(),
  primaryMusclesRaw: z.array(z.string()),
  secondaryMusclesRaw: z.array(z.string()),
  equipmentRaw: z.array(z.string()),
  benefits: z.array(z.string()),
  suggestedRepMin: z.int().nullable(),
  suggestedRepMax: z.int().nullable(),
  confidence: z.number().min(0).max(1),
  segment: z
    .strictObject({
      startSeconds: z.number().nonnegative(),
      endSeconds: z.number().nonnegative(),
    })
    .nullable(),
  normalized: normalizedCandidateSchema.nullable(),
  matchResults: matchResultsSchema.nullable(),
  /** `ai_run_id !== null`: false for a candidate the user named by hand. */
  fromModel: z.boolean(),
  resolvedExercise: z
    .strictObject({ id: z.uuid(), name: z.string().min(1), slug: z.string().min(1) })
    .nullable(),
  decidedAt: z.iso.datetime().nullable(),
  /**
   * Names for every exercise id in `matchResults.ranked`, resolved server-side
   * so the review screen renders the ranked list without a second request.
   */
  matchedExercises: z.array(
    z.strictObject({ id: z.uuid(), name: z.string().min(1), slug: z.string().min(1) }),
  ),
});
export type InspirationCandidate = z.infer<typeof candidateSchema>;

export const inspirationDetailSchema = inspirationListItemSchema.extend({
  notes: z.string().nullable(),
  candidates: z.array(candidateSchema),
});
export type InspirationDetail = z.infer<typeof inspirationDetailSchema>;
