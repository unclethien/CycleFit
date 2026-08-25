/**
 * Schema barrel — the single module drizzle-kit and the db client both read.
 *
 * Later phases add files here (exercise knowledge base in Phase 2, workouts in
 * Phase 3, cycles/reviews in Phase 4). DATA_MODEL.md fixes their shape now;
 * each table is created in the migration of the phase that first writes it.
 */
export * from "./auth.ts";
export * from "./profile.ts";
export * from "./exercises.ts";
export * from "./imports.ts";
