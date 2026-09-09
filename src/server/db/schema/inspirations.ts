import { relations } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  text,
  unique,
  uuid,
} from "drizzle-orm/pg-core";

import {
  CANDIDATE_STATUSES,
  INSPIRATION_MEDIA_KINDS,
  INSPIRATION_STATUSES,
  type InspirationFailureReason,
  type InspirationResolver,
  type MatchResults,
  type NormalizedCandidate,
} from "../../../lib/inspiration/contract.ts";
import { aiRuns } from "./ai.ts";
import { users } from "./auth.ts";
import { createdAt, primaryKeyId, timestampTz, updatedAt } from "./columns.ts";
import { exercises } from "./exercises.ts";

/**
 * The inspiration inbox (DATA_MODEL.md "Domain: inspiration",
 * docs/INSPIRATION_PIPELINE.md).
 *
 * An entry is a thing the user saw somewhere — a clip, a photo, a link — and
 * wants in their library. Nothing here is a training row: an entry produces
 * *candidates*, and a candidate becomes an `exercises` row only when the person
 * clicks one of the four review outcomes. That is the whole reason candidates
 * are a table of their own rather than columns on `exercises`, and why
 * `resolved_exercise_id` is nullable and set on decision rather than on
 * analysis.
 *
 * Media bytes never live in Postgres (the `exercise_media` convention applies
 * here too): `inspiration_media.storage_path` is relative to
 * `MEDIA_STORAGE_PATH` and the file is written by `src/server/media/store.ts`.
 *
 * The status enums are the contract's tuples rather than restated lists, so the
 * values the database enforces and the values the client parses cannot drift.
 */

export const inspirationStatus = pgEnum("inspiration_status", INSPIRATION_STATUSES);

export const inspirationMediaKind = pgEnum(
  "inspiration_media_kind",
  INSPIRATION_MEDIA_KINDS,
);

/**
 * How the bytes arrived. `url_resolved` means a resolver fetched a public
 * direct media URL; `upload` means the person attached the file, which is also
 * where every blocked platform link ends up.
 */
export const inspirationMediaSource = pgEnum("inspiration_media_source", [
  "url_resolved",
  "upload",
]);

export const exerciseCandidateStatus = pgEnum(
  "exercise_candidate_status",
  CANDIDATE_STATUSES,
);

export const inspirations = pgTable(
  "inspirations",
  {
    id: primaryKeyId(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    status: inspirationStatus("status").notNull().default("pending"),
    /** Null for a plain upload with no link behind it. */
    sourceUrl: text("source_url"),
    title: text("title"),
    notes: text("notes"),
    /**
     * Why an entry reached `failed`, or why a `needs_review` entry carries no
     * candidates. Text rather than an enum: the reasons are copy the review
     * screen renders and a new one must not need a migration to be recorded.
     */
    failureReason: text("failure_reason").$type<InspirationFailureReason>(),
    /** Which resolver handled the link; null until one has run. */
    resolver: text("resolver").$type<InspirationResolver>(),
    /**
     * The link resolved to a page rather than to bytes, so the entry is waiting
     * for the person to attach the file. A platform refusing a scrape is this,
     * never `failed` — see the pipeline doc's scraping rule.
     */
    needsUpload: boolean("needs_upload").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    /** The inbox list, newest first. */
    index("inspirations_user_created_at_idx").on(table.userId, table.createdAt.desc()),
  ],
);

/**
 * The stored file. One row per entry, enforced: re-uploading replaces the row
 * rather than leaving two paths where the review screen can only show one.
 */
export const inspirationMedia = pgTable(
  "inspiration_media",
  {
    id: primaryKeyId(),
    inspirationId: uuid("inspiration_id")
      .notNull()
      .references(() => inspirations.id, { onDelete: "cascade" }),
    kind: inspirationMediaKind("kind").notNull(),
    /** Relative to the media root: `inspirations/<id>/<hash>.<ext>`. */
    storagePath: text("storage_path").notNull(),
    mime: text("mime").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    /** Null for an image, and for a video whose container hid its duration. */
    durationSeconds: integer("duration_seconds"),
    width: integer("width"),
    height: integer("height"),
    source: inspirationMediaSource("source").notNull(),
    createdAt: createdAt(),
  },
  (table) => [unique("inspiration_media_inspiration_id_key").on(table.inspirationId)],
);

/**
 * A stretch of the clip one candidate was read from, so a review can say
 * "seconds 12 to 20" instead of pointing at the whole video. `ai_run_id` is the
 * call that proposed the boundaries, null when a person did.
 */
export const inspirationSegments = pgTable(
  "inspiration_segments",
  {
    id: primaryKeyId(),
    inspirationMediaId: uuid("inspiration_media_id")
      .notNull()
      .references(() => inspirationMedia.id, { onDelete: "cascade" }),
    startSeconds: numeric("start_seconds", { precision: 7, scale: 2 }).notNull(),
    endSeconds: numeric("end_seconds", { precision: 7, scale: 2 }).notNull(),
    aiRunId: uuid("ai_run_id").references(() => aiRuns.id, { onDelete: "set null" }),
  },
  (table) => [index("inspiration_segments_media_id_idx").on(table.inspirationMediaId)],
);

/**
 * One proposed exercise. The `*_raw` columns hold what the model (or the
 * person) actually said, verbatim; `normalized` holds the taxonomy slugs those
 * strings mapped onto and `match_results` the ranked knowledge-base matches.
 * Raw strings never create taxonomy rows (PRODUCT_SPEC §10) — anything that
 * does not map stays in `normalized.unresolved` for the human to settle.
 *
 * `ai_run_id` is nullable because a candidate can be entirely hand-authored:
 * with `ENABLE_AI=false`, or after an analysis that came back unusable, the
 * person names the exercise themselves and no model call stands behind the row.
 */
export const exerciseCandidates = pgTable(
  "exercise_candidates",
  {
    id: primaryKeyId(),
    inspirationId: uuid("inspiration_id")
      .notNull()
      .references(() => inspirations.id, { onDelete: "cascade" }),
    /**
     * Set null rather than cascade: losing the timestamps must not delete the
     * candidate a person has already decided about.
     */
    segmentId: uuid("segment_id").references(() => inspirationSegments.id, {
      onDelete: "set null",
    }),
    aiRunId: uuid("ai_run_id").references(() => aiRuns.id, {
      onDelete: "set null",
    }),
    proposedName: text("proposed_name").notNull(),
    movementPatternRaw: text("movement_pattern_raw"),
    primaryMusclesRaw: jsonb("primary_muscles_raw")
      .$type<string[]>()
      .notNull()
      .default([]),
    secondaryMusclesRaw: jsonb("secondary_muscles_raw")
      .$type<string[]>()
      .notNull()
      .default([]),
    equipmentRaw: jsonb("equipment_raw").$type<string[]>().notNull().default([]),
    benefits: jsonb("benefits").$type<string[]>().notNull().default([]),
    suggestedRepMin: integer("suggested_rep_min"),
    suggestedRepMax: integer("suggested_rep_max"),
    /** 0.00-1.00, as the analysis reported it; 1.00 when a person named it. */
    confidence: numeric("confidence", { precision: 3, scale: 2 }).notNull(),
    normalized: jsonb("normalized").$type<NormalizedCandidate>(),
    matchResults: jsonb("match_results").$type<MatchResults>(),
    status: exerciseCandidateStatus("status").notNull().default("pending_review"),
    /**
     * The exercise this candidate ended up as, whichever of the three approve
     * outcomes got it there. Set null on delete so removing an exercise leaves
     * the audit trail rather than erasing the decision.
     */
    resolvedExerciseId: uuid("resolved_exercise_id").references(() => exercises.id, {
      onDelete: "set null",
    }),
    /** Display order within the entry, as the analysis listed them. */
    position: integer("position").notNull(),
    /** Null while the candidate is still waiting for a person. */
    decidedAt: timestampTz("decided_at"),
    createdAt: createdAt(),
  },
  (table) => [
    index("exercise_candidates_inspiration_id_idx").on(
      table.inspirationId,
      table.position,
    ),
    index("exercise_candidates_resolved_exercise_id_idx").on(table.resolvedExerciseId),
    index("exercise_candidates_ai_run_id_idx").on(table.aiRunId),
  ],
);

export const inspirationsRelations = relations(inspirations, ({ one, many }) => ({
  user: one(users, { fields: [inspirations.userId], references: [users.id] }),
  media: one(inspirationMedia, {
    fields: [inspirations.id],
    references: [inspirationMedia.inspirationId],
  }),
  candidates: many(exerciseCandidates),
}));

export const inspirationMediaRelations = relations(
  inspirationMedia,
  ({ one, many }) => ({
    inspiration: one(inspirations, {
      fields: [inspirationMedia.inspirationId],
      references: [inspirations.id],
    }),
    segments: many(inspirationSegments),
  }),
);

export const inspirationSegmentsRelations = relations(
  inspirationSegments,
  ({ one }) => ({
    media: one(inspirationMedia, {
      fields: [inspirationSegments.inspirationMediaId],
      references: [inspirationMedia.id],
    }),
    aiRun: one(aiRuns, {
      fields: [inspirationSegments.aiRunId],
      references: [aiRuns.id],
    }),
  }),
);

export const exerciseCandidatesRelations = relations(exerciseCandidates, ({ one }) => ({
  inspiration: one(inspirations, {
    fields: [exerciseCandidates.inspirationId],
    references: [inspirations.id],
  }),
  segment: one(inspirationSegments, {
    fields: [exerciseCandidates.segmentId],
    references: [inspirationSegments.id],
  }),
  aiRun: one(aiRuns, {
    fields: [exerciseCandidates.aiRunId],
    references: [aiRuns.id],
  }),
  resolvedExercise: one(exercises, {
    fields: [exerciseCandidates.resolvedExerciseId],
    references: [exercises.id],
  }),
}));
