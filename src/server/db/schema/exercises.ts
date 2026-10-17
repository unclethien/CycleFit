import { relations, sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  boolean,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  real,
  text,
  unique,
  uniqueIndex,
  uuid,
  vector,
} from "drizzle-orm/pg-core";

import { users } from "./auth.ts";
import { createdAt, primaryKeyId, timestampTz, updatedAt } from "./columns.ts";

/**
 * Exercise knowledge base (DATA_MODEL.md "Domain: exercise knowledge base (M1)").
 *
 * Seeded from the v2.9 workbook by src/server/imports/exercise-database (see
 * docs/EXERCISE_IMPORT.md), extended later by user-created exercises and, post
 * MVP, by Inspiration Inbox approvals. Every externally-sourced row carries its
 * provenance inline (`source_id` and friends) because docs/DATA_SOURCES.md
 * makes attribution a per-row obligation, not a dataset-level footnote.
 */

/**
 * Note (DATA_MODEL.md): unilateral is `laterality`, not a modality, and
 * `assisted` is expressed as a set-level assisted_load. The workbook cannot
 * produce `timed`/`distance`/`cardio` — those arrive with user-created
 * exercises in Phase 2's custom-exercise form.
 */
export const exerciseModality = pgEnum("exercise_modality", [
  "strength",
  "bodyweight",
  "timed",
  "distance",
  "cardio",
  "isometric",
]);

export const exerciseLaterality = pgEnum("exercise_laterality", [
  "bilateral",
  "unilateral",
  "contralateral",
  "ipsilateral",
  "none",
]);

export const exerciseDifficulty = pgEnum("exercise_difficulty", [
  "beginner",
  "intermediate",
  "advanced",
  "expert",
]);

export const exerciseMechanics = pgEnum("exercise_mechanics", [
  "compound",
  "isolation",
]);

export const exerciseMuscleRole = pgEnum("exercise_muscle_role", [
  "target",
  "primary",
  "secondary",
  "tertiary",
]);

export const exerciseEquipmentRole = pgEnum("exercise_equipment_role", [
  "primary",
  "secondary",
]);

export const exercisePlane = pgEnum("exercise_plane", [
  "sagittal",
  "frontal",
  "transverse",
]);

export const exerciseVariantRelationship = pgEnum("exercise_variant_relationship", [
  "variation",
  "progression",
  "regression",
  "equipment_swap",
]);

export const exerciseSourceKind = pgEnum("exercise_source_kind", [
  "dataset",
  "inspiration",
  "user",
  "importer",
]);

export const exerciseMediaKind = pgEnum("exercise_media_kind", [
  "thumbnail",
  "image",
  "gif",
  "video",
  "external_demo_url",
]);

/**
 * Provenance registry (docs/DATA_SOURCES.md). One row per dataset, importer, or
 * origin; `kind='user'` covers exercises someone types in themselves.
 */
export const exerciseSources = pgTable(
  "exercise_sources",
  {
    id: primaryKeyId(),
    name: text("name").notNull(),
    url: text("url"),
    version: text("version"),
    license: text("license"),
    attribution: text("attribution"),
    kind: exerciseSourceKind("kind").notNull(),
    /**
     * Whose this source is. Null for a dataset, the importer or the shared
     * `user` row; set for an inspiration source, whose title and link are the
     * creator's alone. Deleting the user deletes their sources.
     */
    ownerId: uuid("owner_id").references(() => users.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("exercise_sources_one_user_idx")
      .on(table.kind)
      .where(sql`kind = 'user'`),
    index("exercise_sources_owner_id_idx").on(table.ownerId),
  ],
);

/**
 * Taxonomy tree: `parent_id` links a specific muscle to its broad region (the
 * workbook's Target Muscle Group column), e.g. Rectus Abdominis → Abdominals.
 * Both levels are `muscles` rows so a filter can target either granularity.
 */
export const muscles = pgTable(
  "muscles",
  {
    id: primaryKeyId(),
    name: text("name").notNull().unique(),
    slug: text("slug").notNull().unique(),
    region: text("region"),
    parentId: uuid("parent_id").references((): AnyPgColumn => muscles.id, {
      onDelete: "set null",
    }),
    createdAt: createdAt(),
  },
  (table) => [index("muscles_parent_id_idx").on(table.parentId)],
);

export const equipment = pgTable("equipment", {
  id: primaryKeyId(),
  name: text("name").notNull().unique(),
  slug: text("slug").notNull().unique(),
  /** No source column in the workbook — curated by hand later. */
  category: text("category"),
  createdAt: createdAt(),
});

export const movementPatterns = pgTable("movement_patterns", {
  id: primaryKeyId(),
  name: text("name").notNull().unique(),
  slug: text("slug").notNull().unique(),
  createdAt: createdAt(),
});

export const exercises = pgTable(
  "exercises",
  {
    id: primaryKeyId(),
    name: text("name").notNull(),
    slug: text("slug").notNull().unique(),
    /** No source column in the workbook; stays null on import. */
    description: text("description"),
    modality: exerciseModality("modality").notNull(),
    laterality: exerciseLaterality("laterality"),
    category: text("category"),
    difficulty: exerciseDifficulty("difficulty"),
    bodyRegion: text("body_region"),
    posture: text("posture"),
    loadType: text("load_type"),
    forceType: text("force_type"),
    mechanics: exerciseMechanics("mechanics"),
    active: boolean("active").notNull().default(true),
    /**
     * Null = imported/canonical and visible to everyone; set = someone created
     * this by hand and only they can see it. Deleting the user deletes the row
     * rather than turning it into a built-in one. The history tables that point
     * at an exercise are NO ACTION and, in the migration that introduced this,
     * DEFERRABLE INITIALLY DEFERRED (the schema builder cannot say so): the
     * check runs at commit, so a user's own plans and logs may go with their own
     * exercise in one delete, while another user's history still blocks it.
     */
    createdBy: uuid("created_by").references(() => users.id, {
      onDelete: "cascade",
    }),
    sourceId: uuid("source_id").references(() => exerciseSources.id, {
      onDelete: "set null",
    }),
    /**
     * This source's stable id for the row. The workbook has no native id, so
     * the importer uses the normalized name (docs/EXERCISE_IMPORT.md).
     */
    externalSourceId: text("external_source_id"),
    sourceVersion: text("source_version"),
    attribution: text("attribution"),
    license: text("license"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    // Library filtering (DATA_MODEL.md "Cross-cutting queries & indexes").
    index("exercises_modality_idx").on(table.modality),
    index("exercises_active_idx").on(table.active),
    index("exercises_source_id_idx").on(table.sourceId),
    index("exercises_created_by_idx").on(table.createdBy),
    // Drives the importer's per-row "have I seen this before" lookup.
    index("exercises_external_source_id_idx").on(table.externalSourceId),
  ],
);

export const exerciseMuscles = pgTable(
  "exercise_muscles",
  {
    exerciseId: uuid("exercise_id")
      .notNull()
      .references(() => exercises.id, { onDelete: "cascade" }),
    muscleId: uuid("muscle_id")
      .notNull()
      .references(() => muscles.id, { onDelete: "cascade" }),
    role: exerciseMuscleRole("role").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.exerciseId, table.muscleId, table.role] }),
    index("exercise_muscles_muscle_id_idx").on(table.muscleId),
  ],
);

export const exerciseEquipment = pgTable(
  "exercise_equipment",
  {
    exerciseId: uuid("exercise_id")
      .notNull()
      .references(() => exercises.id, { onDelete: "cascade" }),
    equipmentId: uuid("equipment_id")
      .notNull()
      .references(() => equipment.id, { onDelete: "cascade" }),
    role: exerciseEquipmentRole("role").notNull(),
    quantity: integer("quantity").notNull().default(1),
  },
  (table) => [
    primaryKey({ columns: [table.exerciseId, table.equipmentId, table.role] }),
    index("exercise_equipment_equipment_id_idx").on(table.equipmentId),
  ],
);

/** `rank` is 1-3, matching the workbook's three Movement Pattern columns. */
export const exerciseMovementPatterns = pgTable(
  "exercise_movement_patterns",
  {
    exerciseId: uuid("exercise_id")
      .notNull()
      .references(() => exercises.id, { onDelete: "cascade" }),
    movementPatternId: uuid("movement_pattern_id")
      .notNull()
      .references(() => movementPatterns.id, { onDelete: "cascade" }),
    rank: integer("rank").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.exerciseId, table.movementPatternId] }),
    index("exercise_movement_patterns_pattern_id_idx").on(table.movementPatternId),
  ],
);

export const exercisePlanes = pgTable(
  "exercise_planes",
  {
    exerciseId: uuid("exercise_id")
      .notNull()
      .references(() => exercises.id, { onDelete: "cascade" }),
    plane: exercisePlane("plane").notNull(),
    rank: integer("rank").notNull(),
  },
  (table) => [primaryKey({ columns: [table.exerciseId, table.plane] })],
);

/**
 * Alternate names. `normalized_alias` is the lowercased/punctuation-stripped
 * form the importer matches on, so "Barbell Back Squat" and "barbell back
 * squat" collapse without fuzzy matching at import time.
 */
export const exerciseAliases = pgTable(
  "exercise_aliases",
  {
    id: primaryKeyId(),
    exerciseId: uuid("exercise_id")
      .notNull()
      .references(() => exercises.id, { onDelete: "cascade" }),
    alias: text("alias").notNull(),
    normalizedAlias: text("normalized_alias").notNull(),
    source: text("source"),
    /**
     * Null for the catalog's own aliases, which every user reads. Set to the
     * user whose inspiration link taught it: what someone called a clip is
     * theirs, and only their library search and matching read it.
     */
    ownerId: uuid("owner_id").references(() => users.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (table) => [
    // Nulls not distinct, so the catalog keeps one row per alias while two
    // users may each own the same words on the same exercise.
    unique("exercise_aliases_exercise_id_normalized_alias_owner_key")
      .on(table.exerciseId, table.normalizedAlias, table.ownerId)
      .nullsNotDistinct(),
    index("exercise_aliases_normalized_alias_idx").on(table.normalizedAlias),
  ],
);

/**
 * Explicit relationships between two exercise rows. Deliberately NOT inferred
 * from the workbook's "Combination Exercises" flag, which is a boolean about
 * one row rather than a link between two (docs/EXERCISE_IMPORT.md).
 */
export const exerciseVariants = pgTable(
  "exercise_variants",
  {
    id: primaryKeyId(),
    baseExerciseId: uuid("base_exercise_id")
      .notNull()
      .references(() => exercises.id, { onDelete: "cascade" }),
    variantExerciseId: uuid("variant_exercise_id")
      .notNull()
      .references(() => exercises.id, { onDelete: "cascade" }),
    relationship: exerciseVariantRelationship("relationship").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    unique("exercise_variants_base_variant_key").on(
      table.baseExerciseId,
      table.variantExerciseId,
    ),
    index("exercise_variants_variant_exercise_id_idx").on(table.variantExerciseId),
  ],
);

/**
 * Media rows. Files live on disk under MEDIA_STORAGE_PATH, never in Postgres;
 * workbook rows are `external_demo_url` links to third-party YouTube videos and
 * carry `external_url` only — docs/DATA_SOURCES.md forbids rehosting them.
 */
export const exerciseMedia = pgTable(
  "exercise_media",
  {
    id: primaryKeyId(),
    exerciseId: uuid("exercise_id")
      .notNull()
      .references(() => exercises.id, { onDelete: "cascade" }),
    kind: exerciseMediaKind("kind").notNull(),
    storagePath: text("storage_path"),
    externalUrl: text("external_url"),
    mime: text("mime"),
    license: text("license"),
    attribution: text("attribution"),
    sourceId: uuid("source_id").references(() => exerciseSources.id, {
      onDelete: "set null",
    }),
    position: integer("position").notNull().default(1),
    createdAt: createdAt(),
  },
  (table) => [
    index("exercise_media_exercise_id_idx").on(table.exerciseId),
    index("exercise_media_source_id_idx").on(table.sourceId),
  ],
);

export const userExercisePreferences = pgTable(
  "user_exercise_preferences",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    exerciseId: uuid("exercise_id")
      .notNull()
      .references(() => exercises.id, { onDelete: "cascade" }),
    favorite: boolean("favorite").notNull().default(false),
    disliked: boolean("disliked").notNull().default(false),
    interestScore: real("interest_score"),
    noveltyScore: real("novelty_score"),
    timesPerformed: integer("times_performed").notNull().default(0),
    lastPerformedAt: timestampTz("last_performed_at"),
    lastSuggestedAt: timestampTz("last_suggested_at"),
    notes: text("notes"),
    updatedAt: updatedAt(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.exerciseId] }),
    index("user_exercise_preferences_exercise_id_idx").on(table.exerciseId),
  ],
);

export const exercisesRelations = relations(exercises, ({ many, one }) => ({
  muscles: many(exerciseMuscles),
  equipment: many(exerciseEquipment),
  movementPatterns: many(exerciseMovementPatterns),
  planes: many(exercisePlanes),
  aliases: many(exerciseAliases),
  media: many(exerciseMedia),
  source: one(exerciseSources, {
    fields: [exercises.sourceId],
    references: [exerciseSources.id],
  }),
}));

export const exerciseMusclesRelations = relations(exerciseMuscles, ({ one }) => ({
  exercise: one(exercises, {
    fields: [exerciseMuscles.exerciseId],
    references: [exercises.id],
  }),
  muscle: one(muscles, {
    fields: [exerciseMuscles.muscleId],
    references: [muscles.id],
  }),
}));

export const exerciseEquipmentRelations = relations(exerciseEquipment, ({ one }) => ({
  exercise: one(exercises, {
    fields: [exerciseEquipment.exerciseId],
    references: [exercises.id],
  }),
  equipment: one(equipment, {
    fields: [exerciseEquipment.equipmentId],
    references: [equipment.id],
  }),
}));

export const exerciseMovementPatternsRelations = relations(
  exerciseMovementPatterns,
  ({ one }) => ({
    exercise: one(exercises, {
      fields: [exerciseMovementPatterns.exerciseId],
      references: [exercises.id],
    }),
    movementPattern: one(movementPatterns, {
      fields: [exerciseMovementPatterns.movementPatternId],
      references: [movementPatterns.id],
    }),
  }),
);

export const exerciseMediaRelations = relations(exerciseMedia, ({ one }) => ({
  exercise: one(exercises, {
    fields: [exerciseMedia.exerciseId],
    references: [exercises.id],
  }),
}));

export const exerciseAliasesRelations = relations(exerciseAliases, ({ one }) => ({
  exercise: one(exercises, {
    fields: [exerciseAliases.exerciseId],
    references: [exercises.id],
  }),
}));

/**
 * Vector width of the configured embedding model, probed live before this
 * column existed (docs/DATA_MODEL.md: "N is set from a live probe of the actual
 * embedding endpoint BEFORE the M1 migration").
 *
 * qwen3-embedding:8b returns 4096 dimensions, L2-normalized, deterministic.
 * pgvector fixes this per column and rejects any other width, so a different
 * model means a new additive table — never a rewrite of this one.
 */
export const EMBEDDING_DIMENSIONS = 4096;

/**
 * Semantic search vectors (DATA_MODEL.md "exercise_embeddings").
 *
 * Deliberately unindexed. pgvector's HNSW and IVFFlat both cap at 2000
 * dimensions, so no index is possible at 4096 — and none is needed: an exact
 * cosine scan over ~3,240 rows measures 12-16 ms, which is what DATA_MODEL
 * predicted when it said to skip the index rather than fight the cap.
 *
 * Never compare vectors across models: `embedding_model` is part of the unique
 * key and every query filters on it.
 */
export const exerciseEmbeddings = pgTable(
  "exercise_embeddings",
  {
    id: primaryKeyId(),
    exerciseId: uuid("exercise_id")
      .notNull()
      .references(() => exercises.id, { onDelete: "cascade" }),
    embeddingModel: text("embedding_model").notNull(),
    embeddingDimensions: integer("embedding_dimensions").notNull(),
    embedding: vector("embedding", { dimensions: EMBEDDING_DIMENSIONS }).notNull(),
    /**
     * Hash of the exact text that produced this vector. Lets a backfill skip
     * rows whose source text has not changed, which is what makes re-running it
     * cheap enough to run after every import.
     */
    contentHash: text("content_hash").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    unique("exercise_embeddings_exercise_id_model_key").on(
      table.exerciseId,
      table.embeddingModel,
    ),
    index("exercise_embeddings_model_idx").on(table.embeddingModel),
  ],
);

export const exerciseEmbeddingsRelations = relations(exerciseEmbeddings, ({ one }) => ({
  exercise: one(exercises, {
    fields: [exerciseEmbeddings.exerciseId],
    references: [exercises.id],
  }),
}));
