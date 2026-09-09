/**
 * Schema barrel — the single module drizzle-kit and the db client both read.
 *
 * Later phases add files here (cycle reviews, progression records, the
 * inspiration inbox). DATA_MODEL.md fixes their shape now; each table is
 * created in the migration of the phase that first writes it.
 */
export * from "./auth.ts";
export * from "./profile.ts";
export * from "./exercises.ts";
export * from "./imports.ts";
export * from "./ai.ts";
export * from "./coach.ts";
export * from "./cycle-revisions.ts";
export * from "./workouts.ts";
export * from "./operations.ts";
export * from "./reviews.ts";
export * from "./training-knowledge.ts";
export * from "./inspirations.ts";
export * from "./notifications.ts";
